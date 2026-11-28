import { STATUS_CODES } from "node:http";
import { isSpanContextValid, trace } from "@opentelemetry/api";
import type { ValidationErrorItem } from "./validation-error-items";

export const PROBLEM_JSON_CONTENT_TYPE =
  "application/problem+json; charset=utf-8";

export interface ProblemDetails {
  readonly code: string;
  readonly correlationId: string | null;
  readonly detail: string;
  readonly errors?: readonly ValidationErrorItem[];
  readonly instance: string;
  readonly status: number;
  readonly timestamp: string;
  readonly title: string;
  readonly traceId: string | null;
  readonly type: "about:blank";
}

export interface ProblemDetailsInput {
  readonly code: string;
  /** Of the request's `RequestContext`; `null` when there is none. */
  readonly correlationId: string | null;
  readonly detail: string;
  readonly errors?: readonly ValidationErrorItem[];
  readonly status: number;
  /** Raw request URL; the query string is dropped (it may carry tokens or PII). */
  readonly url: string;
}

/** Standard reason phrase of the status, untranslated (RFC 9457 for `about:blank`). */
const titleOf = (status: number): string => STATUS_CODES[status] ?? "Error";

const pathOf = (url: string): string => {
  const queryStart = url.indexOf("?");
  return queryStart === -1 ? url : url.slice(0, queryStart);
};

/** Trace id of the active OpenTelemetry span; `null` while there is none (T3.08b). */
export const activeTraceId = (): string | null => {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext && isSpanContextValid(spanContext)
    ? spanContext.traceId
    : null;
};

export const buildProblemDetails = (
  input: ProblemDetailsInput,
  now: Date = new Date()
): ProblemDetails => ({
  code: input.code,
  correlationId: input.correlationId,
  detail: input.detail,
  ...(input.errors === undefined ? {} : { errors: input.errors }),
  instance: pathOf(input.url),
  status: input.status,
  timestamp: now.toISOString(),
  title: titleOf(input.status),
  traceId: activeTraceId(),
  type: "about:blank",
});
