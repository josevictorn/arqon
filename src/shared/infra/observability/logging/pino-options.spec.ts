import { TraceFlags, trace } from "@opentelemetry/api";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildPinoOptions,
  createLogDestination,
  createPinoLogger,
  REDACT_PATHS,
  REDACTED_LOG_KEYS,
  REDACTED_VALUE,
} from "./pino-options";

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T/u;
const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const SPAN_ID = "00f067aa0ba902b7";

/** Plays the SDK: `trace.getActiveSpan()` returns a span with these ids. */
const activateSpan = () =>
  vi.spyOn(trace, "getActiveSpan").mockReturnValue(
    trace.wrapSpanContext({
      spanId: SPAN_ID,
      traceFlags: TraceFlags.SAMPLED,
      traceId: TRACE_ID,
    })
  );
const UNREDACTED_SECRET = /"s[013]"/u;

const ENV = {
  LOG_LEVEL: "info",
  NODE_ENV: "production",
  OTEL_SERVICE_NAME: "acme-api",
} as const;

const capture = () => {
  const lines: Record<string, unknown>[] = [];
  const logger = createPinoLogger(ENV, {
    write: (line: string) => lines.push(JSON.parse(line)),
  });
  return { lines, logger };
};

describe("buildPinoOptions", () => {
  it("writes level as a label, ISO time and only service/env as base", () => {
    const { lines, logger } = capture();

    logger.info({ event: "x" }, "hello");

    expect(lines).toEqual([
      {
        env: "production",
        event: "x",
        level: "info",
        msg: "hello",
        service: "acme-api",
        time: expect.stringMatching(ISO_TIME),
      },
    ]);
  });

  it("honours LOG_LEVEL", () => {
    expect(pino(buildPinoOptions({ ...ENV, LOG_LEVEL: "warn" })).level).toBe(
      "warn"
    );
  });

  it.each(REDACTED_LOG_KEYS)(
    "redacts %s at the root and nested two levels",
    (key) => {
      const { lines, logger } = capture();

      logger.info({ a: { [key]: "s1", b: { [key]: "s3" } }, [key]: "s0" });

      expect(lines[0]).toMatchObject({
        a: { [key]: REDACTED_VALUE, b: { [key]: REDACTED_VALUE } },
        [key]: REDACTED_VALUE,
      });
      expect(JSON.stringify(lines)).not.toMatch(UNREDACTED_SECRET);
    }
  );

  it("covers every key at three depths", () => {
    expect(REDACT_PATHS).toHaveLength(REDACTED_LOG_KEYS.length * 3);
  });

  describe("trace correlation (T3.08b)", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("adds traceId and spanId of the active span", () => {
      activateSpan();
      const { lines, logger } = capture();

      logger.info({ event: "x" });

      expect(lines[0]).toMatchObject({ spanId: SPAN_ID, traceId: TRACE_ID });
    });

    it("adds neither field outside a span", () => {
      const { lines, logger } = capture();

      logger.info({ event: "x" });

      expect(lines[0]).not.toHaveProperty("traceId");
      expect(lines[0]).not.toHaveProperty("spanId");
    });

    it("lets the fields of the log call win over the active span", () => {
      activateSpan();
      const { lines, logger } = capture();

      logger.info({ spanId: "explicit", traceId: null });

      expect(lines[0]).toMatchObject({ spanId: "explicit", traceId: null });
    });
  });

  it("serializes err with its stack", () => {
    const { lines, logger } = capture();

    logger.error({ err: new Error("boom") });

    expect(lines[0]).toMatchObject({
      err: { message: "boom", stack: expect.any(String), type: "Error" },
    });
  });
});

describe("createLogDestination", () => {
  it("writes to stdout outside development", () => {
    expect(createLogDestination("production")).toHaveProperty("write");
    expect(createLogDestination("test")).toHaveProperty("write");
  });
});
