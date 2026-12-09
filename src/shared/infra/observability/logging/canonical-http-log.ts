import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pino from "pino";
import { getRequestContextHandle } from "@/shared/infra/http/context/register-request-context-hooks";
import { getHttpErrorContext } from "@/shared/infra/http/errors/http-error-context";
import {
  activeSpanIds,
  type SpanIds,
} from "@/shared/infra/observability/tracing/active-span";
import { sanitizeLogAttributes } from "./sanitize-log-attributes";

export const HTTP_REQUEST_COMPLETED_EVENT = "http.request.completed";

/** ADR-0013 §4.1: infra routes log only when `statusCode >= 400`. */
export const SILENCED_INFRA_PATHS: ReadonlySet<string> = new Set([
  "/health/live",
  "/health/ready",
  "/metrics",
]);

/** Security / rate limit statuses: `warn` (ADR-0013 §3). */
const WARN_STATUSES: ReadonlySet<number> = new Set([401, 403, 429]);
/** Reads: the only requests subject to `LOG_READ_SAMPLE_RATE`. */
const SAMPLED_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

const CLIENT_ERROR_MIN = 400;
const SERVER_ERROR_MIN = 500;

export interface CanonicalLogPolicy {
  /** `[0, 1)`; injectable for tests. Defaults to `Math.random`. */
  readonly random?: () => number;
  /** `LOG_READ_SAMPLE_RATE`, `0`–`1`. */
  readonly readSampleRate: number;
  /** `LOG_SLOW_THRESHOLD_MS`: above it, `warn` + `slow: true`, never sampled. */
  readonly slowThresholdMs: number;
}

export interface CompletedRequest {
  readonly durationMs: number;
  readonly method: string;
  /** Path without the query string. */
  readonly path: string;
  readonly statusCode: number;
}

export type CanonicalLogLevel = "info" | "warn" | "error";

export type CanonicalLogDecision =
  | { readonly emit: false }
  | {
      readonly emit: true;
      readonly level: CanonicalLogLevel;
      readonly slow: boolean;
    };

const SKIP: CanonicalLogDecision = { emit: false };

const levelOf = (statusCode: number, slow: boolean): CanonicalLogLevel => {
  if (statusCode >= SERVER_ERROR_MIN) {
    return "error";
  }
  return slow || WARN_STATUSES.has(statusCode) ? "warn" : "info";
};

/**
 * Whether and how a finished request is logged (ADR-0013 §3 and §4):
 * silenced infra routes, sampled fast successful reads, 100% of the rest.
 */
export const decideCanonicalLog = (
  request: CompletedRequest,
  policy: CanonicalLogPolicy
): CanonicalLogDecision => {
  const failed = request.statusCode >= CLIENT_ERROR_MIN;
  if (!failed && SILENCED_INFRA_PATHS.has(request.path)) {
    return SKIP;
  }
  const slow = request.durationMs > policy.slowThresholdMs;
  const sampled = !(failed || slow) && SAMPLED_METHODS.has(request.method);
  if (sampled && (policy.random ?? Math.random)() >= policy.readSampleRate) {
    return SKIP;
  }
  return { emit: true, level: levelOf(request.statusCode, slow), slow };
};

const pathOf = (url: string): string => {
  const query = url.indexOf("?");
  return query === -1 ? url : url.slice(0, query);
};

const errorOf = (exception: unknown): Error =>
  exception instanceof Error ? exception : new Error(String(exception));

/** The one line of `request`; canonical fields win over `LogContextPort` ones. */
const buildCanonicalLine = (
  request: FastifyRequest,
  reply: FastifyReply,
  decision: Extract<CanonicalLogDecision, { emit: true }>,
  durationMs: number,
  span: SpanIds | undefined
): Record<string, unknown> => {
  const handle = getRequestContextHandle(request);
  const context = handle?.current();
  const error = getHttpErrorContext(request);
  return {
    ...sanitizeLogAttributes(handle?.logAttributes() ?? {}),
    correlationId: context?.correlationId ?? null,
    durationMs,
    errorCode: error?.code ?? null,
    event: HTTP_REQUEST_COMPLETED_EVENT,
    i18nKey: error?.i18nKey ?? null,
    method: request.method,
    // Template (`/users/:id`), never the URL with ids; `null` when no route matched.
    route: request.routeOptions.url ?? null,
    slow: decision.slow,
    // Span of the request as it entered the app (T3.08b); `null` without SDK.
    spanId: span?.spanId ?? null,
    statusCode: reply.statusCode,
    tenantId: context?.tenantId ?? null,
    traceId: span?.traceId ?? null,
    userId: context?.actor.actorType === "USER" ? context.actor.actorId : null,
    // Stack only for 5xx: a 4xx business error never carries one (ADR-0013 §3).
    ...(decision.level === "error" && error !== undefined
      ? { err: errorOf(error.exception) }
      : {}),
  };
};

/**
 * Canonical log line of the HTTP boundary (ADR-0013 §1.1): exactly one
 * `http.request.completed` line per request, when the response finishes.
 *
 * A Fastify `onResponse` hook instead of a Nest interceptor: it also sees the
 * responses Nest's pipeline never reaches as a handler (unknown route `404`,
 * body parser errors) and those written by `GlobalDomainExceptionFilter`.
 * It runs outside the request's async path, so it reads the context through
 * the live handle saved by the `onRequest` hook (T3.05b), and the trace ids
 * through the ones its own `onRequest` hook captured from the active span
 * (T3.08b): the `@fastify/otel` `request` span, child of the HTTP root.
 */
export const registerCanonicalHttpLogHook = (
  fastify: FastifyInstance,
  logger: pino.Logger,
  policy: CanonicalLogPolicy
): void => {
  const spans = new WeakMap<object, SpanIds>();
  fastify.addHook("onRequest", (request, _reply, done) => {
    const span = activeSpanIds();
    if (span !== undefined) {
      spans.set(request, span);
    }
    done();
  });
  fastify.addHook("onResponse", (request, reply, done) => {
    const durationMs = Math.round(reply.elapsedTime);
    const decision = decideCanonicalLog(
      {
        durationMs: reply.elapsedTime,
        method: request.method,
        path: pathOf(request.url),
        statusCode: reply.statusCode,
      },
      policy
    );
    if (decision.emit) {
      const line = buildCanonicalLine(
        request,
        reply,
        decision,
        durationMs,
        spans.get(request)
      );
      logger[decision.level](
        line,
        `${request.method} ${request.routeOptions.url ?? "<unmatched>"} ${reply.statusCode}`
      );
    }
    done();
  });
};
