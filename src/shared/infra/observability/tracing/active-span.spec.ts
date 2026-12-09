import { INVALID_SPAN_CONTEXT, TraceFlags, trace } from "@opentelemetry/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activeSpanIds } from "./active-span";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const SPAN_ID = "00f067aa0ba902b7";

describe("activeSpanIds", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is undefined without an active span", () => {
    expect(activeSpanIds()).toBeUndefined();
  });

  it("is undefined for the invalid span of the no-op API (SDK off)", () => {
    vi.spyOn(trace, "getActiveSpan").mockReturnValue(
      trace.wrapSpanContext(INVALID_SPAN_CONTEXT)
    );

    expect(activeSpanIds()).toBeUndefined();
  });

  it("returns the ids of the active span", () => {
    vi.spyOn(trace, "getActiveSpan").mockReturnValue(
      trace.wrapSpanContext({
        spanId: SPAN_ID,
        traceFlags: TraceFlags.SAMPLED,
        traceId: TRACE_ID,
      })
    );

    expect(activeSpanIds()).toEqual({ spanId: SPAN_ID, traceId: TRACE_ID });
  });
});
