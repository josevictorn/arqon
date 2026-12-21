import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EnvService } from "@/shared/infra/config/env.service";
import { HTTP_SERVER_REQUEST_DURATION } from "@/shared/infra/observability/metrics/http-server-metrics";
import { metricsPrefixOf } from "@/shared/infra/observability/metrics/metrics-registry";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";
import { LogCapture } from "@/test/support/log-capture";

const ITEM_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b";

describe("GET /metrics (T3.08c)", () => {
  let app: NestFastifyApplication;

  const scrape = () => app.inject({ method: "GET", url: "/metrics" });

  beforeAll(async () => {
    app = await createHttpTestApp([HttpFixturesModule]);
  });

  afterAll(async () => {
    await app.close();
  });

  it("exposes the default metrics with the APP_SLUG prefix in the Prometheus text format", async () => {
    const prefix = metricsPrefixOf(app.get(EnvService).get("APP_SLUG"));

    const response = await scrape();

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe(
      "text/plain; version=0.0.4; charset=utf-8"
    );
    expect(response.body).toMatch(
      new RegExp(`^${prefix}process_cpu_user_seconds_total \\d`, "mu")
    );
  });

  it("records the HTTP latency by route template, never with the id", async () => {
    const route = `/${FIXTURES_PREFIX}/items/:id`;
    await app.inject({
      method: "GET",
      url: `/${FIXTURES_PREFIX}/items/${ITEM_ID}`,
    });
    await LogCapture.settle();

    const { body } = await scrape();

    expect(body).toContain(
      `${HTTP_SERVER_REQUEST_DURATION}_bucket{le="+Inf",http_request_method="GET",http_response_status_code="200",http_route="${route}"} 1`
    );
    expect(body).not.toContain(ITEM_ID);
    expect(body).not.toContain('http_route="/metrics"');
  });
});
