import { diag, SeverityNumber } from "@opentelemetry/api";
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import type pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OtlpLogStream, withOtlpLogStream } from "./otlp-log-stream";
import { createPinoLogger, REDACTED_VALUE } from "./pino-options";
import {
  MAX_LOG_STRING_LENGTH,
  sanitizeLogAttributes,
} from "./sanitize-log-attributes";

const ENV = {
  LOG_LEVEL: "info",
  NODE_ENV: "production",
  OTEL_SERVICE_NAME: "acme-api",
} as const;

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const SPAN_ID = "00f067aa0ba902b7";
const SECRET_PASSWORD = "hunter2-t308d";
const SECRET_TOKEN = "Bearer t308d-secret-token";
const NANOS_PER_MILLI = 1_000_000;
const MILLIS_PER_SECOND = 1000;

/** The SDK side in memory: every record exported as soon as it is emitted. */
const otlpSide = () => {
  const exporter = new InMemoryLogRecordExporter();
  const provider = new LoggerProvider({
    processors: [new SimpleLogRecordProcessor({ exporter })],
  });
  return {
    exporter,
    stream: new OtlpLogStream(provider.getLogger("test")),
  };
};

/** A Pino logger writing to a stdout capture and, via OTLP, to memory. */
const setup = () => {
  const stdout: string[] = [];
  const otlp = otlpSide();
  const logger = createPinoLogger(
    ENV,
    withOtlpLogStream(
      { write: (line: string) => stdout.push(line) },
      true,
      otlp.stream
    )
  );
  return {
    logger,
    records: () => otlp.exporter.getFinishedLogRecords(),
    stdout,
  };
};

const millisOf = ([seconds, nanos]: readonly [number, number]): number =>
  seconds * MILLIS_PER_SECOND + Math.round(nanos / NANOS_PER_MILLI);

describe("OtlpLogStream (ADR-0034)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ships the stdout line byte for byte: already redacted and truncated", () => {
    const { logger, records, stdout } = setup();

    logger.info(
      {
        authorization: SECRET_TOKEN,
        event: "http.request.completed",
        ...sanitizeLogAttributes({ note: "n".repeat(2000) }),
        password: SECRET_PASSWORD,
      },
      "POST /items/:id 201"
    );

    expect(stdout).toHaveLength(1);
    expect(records()).toHaveLength(1);
    const [line] = stdout as [string];
    const body = records()[0]?.body;
    expect(body).toBe(line.trimEnd());
    expect(JSON.parse(String(body))).toMatchObject({
      authorization: REDACTED_VALUE,
      note: "n".repeat(MAX_LOG_STRING_LENGTH),
      password: REDACTED_VALUE,
    });
    expect(String(body)).not.toContain(SECRET_PASSWORD);
    expect(String(body)).not.toContain("t308d-secret-token");
  });

  it("fills severity, timestamp and trace context from the line", () => {
    const { logger, records, stdout } = setup();

    logger.warn({ spanId: SPAN_ID, traceId: TRACE_ID }, "slow");

    const [record] = records();
    const line = JSON.parse(stdout[0] ?? "{}") as { time: string };
    expect(record).toMatchObject({
      severityNumber: SeverityNumber.WARN,
      severityText: "warn",
      spanContext: { spanId: SPAN_ID, traceId: TRACE_ID },
    });
    expect(millisOf(record?.hrTime ?? [0, 0])).toBe(Date.parse(line.time));
  });

  it.each([
    ["debug", SeverityNumber.DEBUG],
    ["info", SeverityNumber.INFO],
    ["error", SeverityNumber.ERROR],
    ["fatal", SeverityNumber.FATAL],
  ] as const)("maps level %s to severity %s", (level, severity) => {
    const otlp = otlpSide();

    otlp.stream.write(`${JSON.stringify({ level })}\n`);

    expect(otlp.exporter.getFinishedLogRecords()[0]?.severityNumber).toBe(
      severity
    );
  });

  it("attaches no trace when the line has no valid ids", () => {
    const otlp = otlpSide();

    otlp.stream.write(
      `${JSON.stringify({ level: "info", spanId: null, traceId: "zz" })}\n`
    );

    expect(otlp.exporter.getFinishedLogRecords()[0]?.spanContext).toBe(
      undefined
    );
  });

  it("ships a line that is not JSON as is, without severity", () => {
    const otlp = otlpSide();

    otlp.stream.write("plain text\n");
    otlp.stream.write("\n");

    const records = otlp.exporter.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ body: "plain text" });
    expect(records[0]?.severityNumber).toBe(undefined);
  });

  it("never throws into the log call when the SDK fails: diag only", () => {
    const failure = new Error("boom");
    const error = vi.spyOn(diag, "error").mockImplementation(() => undefined);
    const stream = new OtlpLogStream({
      emit: () => {
        throw failure;
      },
      enabled: () => true,
    });

    expect(() => stream.write('{"level":"info"}\n')).not.toThrow();
    expect(error).toHaveBeenCalledWith("OTLP log record dropped", failure);
  });

  it("lets the logger level filter both streams", () => {
    const { logger, records, stdout } = setup();

    logger.debug("hidden");

    expect(stdout).toEqual([]);
    expect(records()).toEqual([]);
  });
});

describe("withOtlpLogStream", () => {
  it("returns the destination itself when OTLP logs are off", () => {
    const destination: pino.DestinationStream = { write: vi.fn() };

    expect(withOtlpLogStream(destination, false)).toBe(destination);
  });

  it("flushes the destination through logger.flush (multistream has no flush of its own)", async () => {
    const flush = vi.fn((callback: () => void) => setImmediate(callback));
    const destination = { flush, write: vi.fn() };
    const logger = createPinoLogger(
      ENV,
      withOtlpLogStream(destination, true, otlpSide().stream)
    );

    await new Promise<void>((resolve) => logger.flush(() => resolve()));

    expect(flush).toHaveBeenCalledOnce();
  });

  it("calls back at once when the destination cannot flush", async () => {
    const logger = createPinoLogger(
      ENV,
      withOtlpLogStream({ write: vi.fn() }, true, otlpSide().stream)
    );

    await expect(
      new Promise<void>((resolve) => logger.flush(() => resolve()))
    ).resolves.toBeUndefined();
  });
});
