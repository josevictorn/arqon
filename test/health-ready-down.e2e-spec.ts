import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { RedisService } from "@/shared/infra/cache/redis.service";
import { EnvService } from "@/shared/infra/config/env.service";
import { parseEnv } from "@/shared/infra/config/load-env";
import { RedisHealthIndicator } from "@/shared/infra/http/health/indicators/redis.health-indicator";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import { LogCapture } from "@/test/support/log-capture";

const TIMEOUT_MS = 300;
/** Event loop and the other checks; far below the driver's own retry time. */
const MARGIN_MS = 700;
/** Nothing listens on port 1: the PING waits in the offline queue. */
const CLOSED_REDIS_URL = "redis://127.0.0.1:1";
/** What a driver error would leak: host, errno, our own timeout message. */
const DRIVER_DETAILS = /127\.0\.0\.1|ECONNREFUSED|timed out/iu;

/** A real `RedisService` (and its `ioredis` client) on a closed port. */
const closedRedisService = (): RedisService =>
  parseEnv({ ...process.env, REDIS_URL: CLOSED_REDIS_URL }).fold(
    (issues) => {
      throw new Error(`Invalid test env: ${JSON.stringify(issues)}`);
    },
    (env) => new RedisService(new EnvService(env))
  );

describe("GET /health/ready with Redis down (T3.08c)", () => {
  const capture = new LogCapture();
  let app: NestFastifyApplication;
  let closedRedis: RedisService;

  const request = async (url: string) => {
    const response = await app.inject({ method: "GET", url });
    await LogCapture.settle();
    return response;
  };

  beforeAll(async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    vi.stubEnv("HEALTH_CHECK_TIMEOUT_MS", String(TIMEOUT_MS));
    closedRedis = closedRedisService();
    // ioredis emits `error` on every refused reconnect; keep the output quiet.
    closedRedis.client.on("error", () => undefined);
    app = await createHttpTestApp([], {
      configure: (builder) => {
        builder
          .overrideProvider(RedisHealthIndicator)
          .useValue(new RedisHealthIndicator(closedRedis));
      },
      logDestination: capture.stream,
    });
  });

  afterAll(async () => {
    await app.close();
    closedRedis.client.disconnect();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    capture.clear();
  });

  it("answers 503 with redis down, no driver message, within the timeout", async () => {
    const startedAt = performance.now();
    const response = await request("/health/ready");
    const elapsedMs = performance.now() - startedAt;

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      checks: { mongodb: "up", postgres: "up", redis: "down" },
      status: "error",
    });
    expect(response.body).not.toMatch(DRIVER_DETAILS);
    expect(elapsedMs).toBeGreaterThanOrEqual(TIMEOUT_MS - 5);
    expect(elapsedMs).toBeLessThan(TIMEOUT_MS + MARGIN_MS);
  });

  it("logs the 503 as error, with the reason of each down check", async () => {
    await request("/health/ready");

    expect(capture.canonical()).toEqual([
      expect.objectContaining({
        healthCheckFailures: { redis: "timeout" },
        healthChecks: { mongodb: "up", postgres: "up", redis: "down" },
        level: "error",
        route: "/health/ready",
        statusCode: 503,
      }),
    ]);
  });

  it("keeps GET /health/live 200: liveness never touches a dependency", async () => {
    const response = await request("/health/live");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });
});
