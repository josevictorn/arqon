import { Injectable } from "@nestjs/common";
import { Histogram } from "@prometheus-io/client";
import type { FastifyInstance } from "fastify";
import { MetricsRegistry } from "./metrics-registry";

/** OTel semconv `http.server.request.duration`, as Prometheus names it. */
export const HTTP_SERVER_REQUEST_DURATION =
  "http_server_request_duration_seconds";

/** OTel semconv default buckets of `http.server.request.duration`, in seconds. */
export const HTTP_SERVER_DURATION_BUCKETS: readonly number[] = [
  0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10,
];

/** `http_route` of a request no route matched (unknown route `404`). */
export const UNMATCHED_ROUTE = "unmatched";

/** `http_request_method` of a method outside the known set (OTel semconv). */
export const OTHER_METHOD = "_OTHER";

/** Probes and scrapes: their rate would drown the API's latency and traffic. */
export const UNMETERED_ROUTES: ReadonlySet<string> = new Set([
  "/health/live",
  "/health/ready",
  "/metrics",
]);

const KNOWN_METHODS: ReadonlySet<string> = new Set([
  "CONNECT",
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
  "TRACE",
]);

const MS_PER_SECOND = 1000;

type HttpServerLabel =
  | "http_request_method"
  | "http_response_status_code"
  | "http_route";

export interface ServedRequest {
  readonly durationMs: number;
  readonly method: string;
  /** Route template (`/users/:id`); `undefined` when no route matched. */
  readonly route: string | undefined;
  readonly statusCode: number;
}

/**
 * HTTP server latency (T3.08c), with the OTel semconv labels the provisioned
 * Grafana dashboard reads. Every label has a bounded set of values: the route
 * is always the template, never the raw URL, and an unknown method from the
 * client becomes `_OTHER`.
 */
@Injectable()
export class HttpServerMetrics {
  private readonly duration: Histogram<HttpServerLabel>;

  constructor(metrics: MetricsRegistry) {
    this.duration = new Histogram({
      buckets: [...HTTP_SERVER_DURATION_BUCKETS],
      help: "Duration of HTTP server requests, by method, route template and status code.",
      labelNames: [
        "http_request_method",
        "http_response_status_code",
        "http_route",
      ],
      name: HTTP_SERVER_REQUEST_DURATION,
      registers: [metrics.registry],
    });
  }

  record(request: ServedRequest): void {
    if (request.route !== undefined && UNMETERED_ROUTES.has(request.route)) {
      return;
    }
    this.duration.observe(
      {
        http_request_method: KNOWN_METHODS.has(request.method)
          ? request.method
          : OTHER_METHOD,
        http_response_status_code: request.statusCode,
        http_route: request.route ?? UNMATCHED_ROUTE,
      },
      request.durationMs / MS_PER_SECOND
    );
  }
}

/**
 * Records every response in `metrics`, at the same point and with the same
 * duration (`reply.elapsedTime`) as the canonical log line (T3.08a): a
 * Fastify `onResponse` hook also sees the unknown route `404` and the
 * responses of `GlobalDomainExceptionFilter`.
 */
export const registerHttpMetricsHook = (
  fastify: FastifyInstance,
  metrics: HttpServerMetrics
): void => {
  fastify.addHook("onResponse", (request, reply, done) => {
    metrics.record({
      durationMs: reply.elapsedTime,
      method: request.method,
      route: request.routeOptions.url,
      statusCode: reply.statusCode,
    });
    done();
  });
};
