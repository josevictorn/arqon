import { isSpanContextValid, trace } from "@opentelemetry/api";

/** W3C ids of a span, under the field names of ADR-0013. */
export interface SpanIds {
  readonly spanId: string;
  readonly traceId: string;
}

/**
 * Ids of the active OpenTelemetry span; `undefined` when there is none, or
 * when the SDK is off (the no-op API hands out an invalid span context).
 */
export const activeSpanIds = (): SpanIds | undefined => {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (spanContext === undefined || !isSpanContextValid(spanContext)) {
    return;
  }
  return { spanId: spanContext.spanId, traceId: spanContext.traceId };
};
