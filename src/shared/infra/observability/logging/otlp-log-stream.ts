import {
  type Context,
  diag,
  isSpanContextValid,
  type Logger,
  logs,
  ROOT_CONTEXT,
  SeverityNumber,
  type SpanContext,
  TraceFlags,
  trace,
} from "@opentelemetry/api";
import pino from "pino";

/** Instrumentation scope of the records (`scope_name` in Loki). */
export const OTLP_LOG_SCOPE = "root-logger";

/** Pino level label → OTel severity (logs data model). */
const SEVERITY_BY_LEVEL: Readonly<Record<string, SeverityNumber>> = {
  debug: SeverityNumber.DEBUG,
  error: SeverityNumber.ERROR,
  fatal: SeverityNumber.FATAL,
  info: SeverityNumber.INFO,
  trace: SeverityNumber.TRACE,
  warn: SeverityNumber.WARN,
};

type LineFields = Readonly<Record<string, unknown>>;

const parseLine = (line: string): LineFields => {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as LineFields)
      : {};
  } catch {
    return {};
  }
};

const stringField = (fields: LineFields, key: string): string | undefined => {
  const value = fields[key];
  return typeof value === "string" ? value : undefined;
};

const timestampOf = (fields: LineFields): Date | undefined => {
  const time = stringField(fields, "time");
  const date = time === undefined ? undefined : new Date(time);
  return date === undefined || Number.isNaN(date.getTime()) ? undefined : date;
};

/**
 * The trace of the line, from its own `traceId` / `spanId`: the canonical
 * HTTP line is written in `onResponse`, outside the request's async context,
 * so the active span is not the one it belongs to. No ids, no trace (never
 * the active one).
 */
const contextOf = (fields: LineFields): Context => {
  const spanContext: SpanContext = {
    isRemote: true,
    spanId: stringField(fields, "spanId") ?? "",
    traceFlags: TraceFlags.SAMPLED,
    traceId: stringField(fields, "traceId") ?? "",
  };
  return isSpanContextValid(spanContext)
    ? trace.setSpanContext(ROOT_CONTEXT, spanContext)
    : ROOT_CONTEXT;
};

/**
 * Pino destination that ships each line via the OTel Logs API (ADR-0034).
 * It gets the line **already serialized**, after `redact`, the
 * `sanitizeLogAttributes` truncation and the canonical sampling, and sends it
 * as the record body byte for byte: what reaches Loki is what stdout got.
 * `level`, `time`, `traceId` and `spanId` are read back from the line only to
 * fill the record's native fields (severity, timestamp, `trace_id` /
 * `span_id`, which Tempo's "Logs for this span" queries).
 *
 * `emit` only enqueues into the SDK's bounded batch queue; it never blocks
 * and never throws into the log call.
 */
export class OtlpLogStream {
  constructor(
    private readonly logger: Logger = logs.getLogger(OTLP_LOG_SCOPE)
  ) {}

  write(chunk: string): void {
    const line = chunk.endsWith("\n") ? chunk.slice(0, -1) : chunk;
    if (line.length === 0) {
      return;
    }
    try {
      const fields = parseLine(line);
      const level = stringField(fields, "level");
      const severityNumber =
        level === undefined ? undefined : SEVERITY_BY_LEVEL[level];
      const timestamp = timestampOf(fields);
      this.logger.emit({
        body: line,
        context: contextOf(fields),
        ...(level === undefined ? {} : { severityText: level }),
        ...(severityNumber === undefined ? {} : { severityNumber }),
        ...(timestamp === undefined ? {} : { timestamp }),
      });
    } catch (error) {
      diag.error("OTLP log record dropped", error);
    }
  }
}

type FlushCallback = (error?: Error | null) => void;

/** A destination that can write out what it buffered (`pino-pretty`, SonicBoom). */
type FlushableStream = pino.DestinationStream & {
  readonly flush: (callback: FlushCallback) => void;
};

const isFlushable = (
  stream: pino.DestinationStream
): stream is FlushableStream =>
  "flush" in stream && typeof stream.flush === "function";

/**
 * `destination` (stdout, `pino-pretty` or a test capture) plus, when
 * `otlpEnabled`, an `OtlpLogStream` with the very same lines. Off, the
 * destination is returned as is: no extra stream, no parsing.
 *
 * `pino.multistream` has no `flush(cb)`, so `logger.flush()` would return at
 * once: the result flushes `destination` itself (the `OtlpLogStream` hands
 * each record to the SDK on write; the SDK flushes in `shutdownTracing`).
 */
export const withOtlpLogStream = (
  destination: pino.DestinationStream,
  otlpEnabled: boolean,
  otlpStream: pino.DestinationStream = new OtlpLogStream()
): pino.DestinationStream => {
  if (!otlpEnabled) {
    return destination;
  }
  const streams = pino.multistream([
    // `trace`: let every line the logger level lets through reach both.
    { level: "trace", stream: destination },
    { level: "trace", stream: otlpStream },
  ]);
  return Object.assign(streams, {
    flush: (callback: FlushCallback): void => {
      if (isFlushable(destination)) {
        destination.flush(callback);
      } else {
        callback();
      }
    },
  });
};
