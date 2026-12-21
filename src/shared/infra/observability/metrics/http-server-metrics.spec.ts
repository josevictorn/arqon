import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EnvService } from "@/shared/infra/config/env.service";
import {
  HTTP_SERVER_REQUEST_DURATION,
  HttpServerMetrics,
  registerHttpMetricsHook,
} from "./http-server-metrics";
import { MetricsRegistry } from "./metrics-registry";

const env = { get: () => "acme" } as unknown as EnvService;
const RAW_IDS = /42|43|123/u;

/** `_count` series of the histogram, one line each. */
const countSeries = async (metrics: MetricsRegistry): Promise<string[]> =>
  (await metrics.metrics())
    .split("\n")
    .filter((line) => line.startsWith(`${HTTP_SERVER_REQUEST_DURATION}_count`));

describe("HttpServerMetrics", () => {
  let metrics: MetricsRegistry;
  let http: HttpServerMetrics;

  beforeEach(() => {
    metrics = new MetricsRegistry(env);
    http = new HttpServerMetrics(metrics);
  });

  it("observes the duration in seconds with the semconv labels, unprefixed", async () => {
    http.record({
      durationMs: 30,
      method: "GET",
      route: "/users/:id",
      statusCode: 200,
    });

    const text = await metrics.metrics();

    expect(text).toContain(
      `${HTTP_SERVER_REQUEST_DURATION}_bucket{le="0.025",http_request_method="GET",http_response_status_code="200",http_route="/users/:id"} 0`
    );
    expect(text).toContain(
      `${HTTP_SERVER_REQUEST_DURATION}_bucket{le="0.05",http_request_method="GET",http_response_status_code="200",http_route="/users/:id"} 1`
    );
    expect(text).toContain(
      `${HTTP_SERVER_REQUEST_DURATION}_sum{http_request_method="GET",http_response_status_code="200",http_route="/users/:id"} 0.03`
    );
  });

  it("labels an unmatched route `unmatched` and an unknown method `_OTHER`", async () => {
    http.record({
      durationMs: 1,
      method: "PROPFIND",
      route: undefined,
      statusCode: 404,
    });

    expect(await countSeries(metrics)).toEqual([
      `${HTTP_SERVER_REQUEST_DURATION}_count{http_request_method="_OTHER",http_response_status_code="404",http_route="unmatched"} 1`,
    ]);
  });

  it.each(["/health/live", "/health/ready", "/metrics"])(
    "does not meter %s",
    async (route) => {
      http.record({ durationMs: 1, method: "GET", route, statusCode: 503 });

      expect(await countSeries(metrics)).toEqual([]);
    }
  );
});

describe("registerHttpMetricsHook", () => {
  let fastify: FastifyInstance;
  let metrics: MetricsRegistry;

  beforeEach(async () => {
    metrics = new MetricsRegistry(env);
    fastify = Fastify();
    registerHttpMetricsHook(fastify, new HttpServerMetrics(metrics));
    fastify.get("/items/:id", () => ({ ok: true }));
    await fastify.ready();
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("records the route template, never the raw URL, and the unknown route 404", async () => {
    await fastify.inject({ method: "GET", url: "/items/42?x=1" });
    await fastify.inject({ method: "GET", url: "/items/43" });
    await fastify.inject({ method: "GET", url: "/nope/123" });

    const series = await countSeries(metrics);

    expect(series).toEqual([
      `${HTTP_SERVER_REQUEST_DURATION}_count{http_request_method="GET",http_response_status_code="200",http_route="/items/:id"} 2`,
      `${HTTP_SERVER_REQUEST_DURATION}_count{http_request_method="GET",http_response_status_code="404",http_route="unmatched"} 1`,
    ]);
    expect(series.join("\n")).not.toMatch(RAW_IDS);
  });
});
