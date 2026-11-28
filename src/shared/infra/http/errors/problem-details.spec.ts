import { type Span, trace } from "@opentelemetry/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activeTraceId, buildProblemDetails } from "./problem-details";

const NOW = new Date("2026-10-29T20:05:00.000Z");
const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const CORRELATION_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6c";

const spanWith = (traceId: string) =>
  ({
    spanContext: () => ({ spanId: "b7ad6b7169203331", traceFlags: 1, traceId }),
  }) as unknown as Span;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildProblemDetails", () => {
  it("builds an RFC 9457 body with the ADR-0029 extensions", () => {
    const body = buildProblemDetails(
      {
        code: "COMMON.RESOURCE_NOT_FOUND",
        correlationId: CORRELATION_ID,
        detail: "errors.common.resource_not_found",
        status: 404,
        url: "/users/u-1",
      },
      NOW
    );

    expect(body).toEqual({
      code: "COMMON.RESOURCE_NOT_FOUND",
      correlationId: CORRELATION_ID,
      detail: "errors.common.resource_not_found",
      instance: "/users/u-1",
      status: 404,
      timestamp: "2026-10-29T20:05:00.000Z",
      title: "Not Found",
      traceId: null,
      type: "about:blank",
    });
  });

  it("adds errors only when given (COMMON.VALIDATION_FAILED)", () => {
    const errors = [{ code: "too_small", message: "Too small", path: "name" }];
    const input = {
      code: "COMMON.VALIDATION_FAILED",
      correlationId: null,
      detail: "errors.common.validation_failed",
      status: 400,
      url: "/widgets",
    };

    expect(buildProblemDetails({ ...input, errors }, NOW).errors).toEqual(
      errors
    );
    expect(buildProblemDetails(input, NOW)).not.toHaveProperty("errors");
  });

  it("keeps correlationId null when there is no request context", () => {
    const body = buildProblemDetails({
      code: "COMMON.BAD_REQUEST",
      correlationId: null,
      detail: "x",
      status: 400,
      url: "/",
    });

    expect(body.correlationId).toBeNull();
  });

  it("drops the query string from instance", () => {
    const body = buildProblemDetails({
      code: "COMMON.BAD_REQUEST",
      correlationId: null,
      detail: "x",
      status: 400,
      url: "/reset?token=secret&a=1",
    });

    expect(body.instance).toBe("/reset");
  });

  it("falls back to a generic title for a status without reason phrase", () => {
    const body = buildProblemDetails({
      code: "COMMON.BAD_REQUEST",
      correlationId: null,
      detail: "x",
      status: 499,
      url: "/",
    });

    expect(body.title).toBe("Error");
  });

  it("uses the current time by default", () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const body = buildProblemDetails({
        code: "C.X",
        correlationId: null,
        detail: "x",
        status: 400,
        url: "/",
      });

      expect(body.timestamp).toBe("2026-10-29T20:05:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("activeTraceId", () => {
  it("is null without an active span (no OpenTelemetry SDK yet)", () => {
    expect(activeTraceId()).toBeNull();
  });

  it("reads the trace id of the active span", () => {
    vi.spyOn(trace, "getActiveSpan").mockReturnValue(spanWith(TRACE_ID));

    expect(activeTraceId()).toBe(TRACE_ID);
  });

  it("is null for an invalid span context", () => {
    vi.spyOn(trace, "getActiveSpan").mockReturnValue(
      spanWith("00000000000000000000000000000000")
    );

    expect(activeTraceId()).toBeNull();
  });
});
