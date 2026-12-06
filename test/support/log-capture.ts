import { HTTP_REQUEST_COMPLETED_EVENT } from "@/shared/infra/observability/logging/canonical-http-log";

export type LogLine = Record<string, unknown>;

/**
 * In-memory Pino destination: every JSON line the app writes, parsed. Pass
 * `capture.stream` as `logDestination` to `createHttpTestApp`.
 */
export class LogCapture {
  readonly lines: LogLine[] = [];
  /** Raw text, to assert that a value appears in no line at all. */
  raw = "";

  readonly stream = {
    write: (chunk: string): void => {
      this.raw += chunk;
      for (const line of chunk.split("\n")) {
        if (line.trim().length > 0) {
          this.lines.push(JSON.parse(line) as LogLine);
        }
      }
    },
  };

  /** The `http.request.completed` lines. */
  canonical(): LogLine[] {
    return this.lines.filter(
      (line) => line.event === HTTP_REQUEST_COMPLETED_EVENT
    );
  }

  clear(): void {
    this.lines.length = 0;
    this.raw = "";
  }

  /**
   * Waits for the `onResponse` hooks: `inject()` may resolve before they run.
   */
  static async settle(): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
  }
}
