/**
 * Structured attributes of a log line. The adapter truncates strings at 512
 * chars and arrays at 10 items and redacts sensitive keys (ADR-0013 §4).
 */
export type LogAttributes = Readonly<Record<string, unknown>>;

/**
 * Diagnostic logger for use cases (ADR-0013 §2, ADR-0032). Only `debug`: it is
 * off in production (`LOG_LEVEL=info`). `info` / `warn` / `error` live only at
 * the boundaries (canonical log lines); to enrich the line of the current
 * request, use `LogContextPort.set()` instead.
 */
export abstract class LoggerPort {
  abstract debug(message: string, meta?: LogAttributes): void;
}
