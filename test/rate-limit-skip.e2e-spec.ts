import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { TestingModuleBuilder } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { OrganizationRateLimitPolicy } from "@/shared/application/rate-limit/organization-rate-limit.policy";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FIXTURES_PREFIX,
  fixedOrganizationRpm,
  HttpFixturesModule,
  setTenantFromTestHeader,
  TEST_TENANT_HEADER,
} from "@/test/support/http-fixtures.module";
import { LogCapture } from "@/test/support/log-capture";

const ORG_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b";
const PROBES = ["/health/live", "/health/ready", "/metrics"] as const;
const ATTEMPTS = 3;

/** Global limit of 1 and organization RPM of 1: anything above is a 429. */
describe("Rate limit: global limit and skipped probes (T3.09)", () => {
  const capture = new LogCapture();
  let app: NestFastifyApplication;

  const get = async (url: string, headers: Record<string, string> = {}) => {
    const response = await app.inject({ headers, method: "GET", url });
    await LogCapture.settle();
    return response;
  };

  beforeAll(async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    vi.stubEnv("RATE_LIMIT_DEFAULT_LIMIT", "1");
    app = await createHttpTestApp([HttpFixturesModule], {
      configure: (builder: TestingModuleBuilder) => {
        builder
          .overrideProvider(OrganizationRateLimitPolicy)
          .useValue(fixedOrganizationRpm(1));
      },
      configureApp: setTenantFromTestHeader,
      logDestination: capture.stream,
    });
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it.each(PROBES)("%s never gets 429, even with a tenant", async (url) => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: each request must see the previous count.
      const response = await get(url, { [TEST_TENANT_HEADER]: ORG_ID });
      statuses.push(response.statusCode);
    }

    expect(statuses).toEqual([200, 200, 200]);
    expect(
      (await get(url)).headers["ratelimit-limit"],
      "a skipped route has no RateLimit-* headers"
    ).toBeUndefined();
  });

  it("applies the global limit to every other route, logging the 429 as warn", async () => {
    const url = `/${FIXTURES_PREFIX}/items/global-limit`;
    const first = await get(url);
    capture.clear();

    const second = await get(url);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);
    expect(capture.canonical()).toEqual([
      expect.objectContaining({
        errorCode: "COMMON.TOO_MANY_REQUESTS",
        level: "warn",
        rateLimitScope: "ip",
        rateLimitThrottler: "default",
        statusCode: 429,
      }),
    ]);
  });
});
