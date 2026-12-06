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
import { HealthController } from "@/shared/infra/http/health/health.controller";
import { MAX_LOG_STRING_LENGTH } from "@/shared/infra/observability/logging/sanitize-log-attributes";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";
import { LogCapture } from "@/test/support/log-capture";

const ITEM_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b";
const SECRET_PASSWORD = "hunter2-t308a";
const SECRET_TOKEN = "Bearer t308a-secret-token";

/** Copies the route metadata (`@Get`...) that a spy would otherwise hide. */
const copyRouteMetadata = (from: object, to: object): void => {
  for (const key of Reflect.getMetadataKeys(from)) {
    Reflect.defineMetadata(key, Reflect.getMetadata(key, from), to);
  }
};

describe("Canonical HTTP log line (ADR-0013)", () => {
  const capture = new LogCapture();
  // Spied before the app boots: Nest binds the handler at init.
  const originalLive = HealthController.prototype.live;
  const live = vi.spyOn(HealthController.prototype, "live");
  copyRouteMetadata(originalLive, live);
  let app: NestFastifyApplication;

  const request = async (
    options: Parameters<NestFastifyApplication["inject"]>[0]
  ) => {
    const response = await app.inject(options);
    await LogCapture.settle();
    return response;
  };

  beforeAll(async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    vi.stubEnv("LOG_READ_SAMPLE_RATE", "1");
    app = await createHttpTestApp([HttpFixturesModule], {
      logDestination: capture.stream,
    });
  });

  afterAll(async () => {
    await app.close();
    live.mockRestore();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    capture.clear();
  });

  it("writes exactly one line per POST, with the route template and the LogContextPort attributes", async () => {
    const response = await request({
      headers: { authorization: SECRET_TOKEN, cookie: "session=t308a" },
      method: "POST",
      payload: { note: "n".repeat(2000), password: SECRET_PASSWORD },
      url: `/${FIXTURES_PREFIX}/items/${ITEM_ID}`,
    });

    expect(response.statusCode).toBe(201);
    expect(capture.lines).toHaveLength(1);
    const [line] = capture.canonical();
    expect(line).toMatchObject({
      correlationId: response.headers["x-correlation-id"],
      durationMs: expect.any(Number),
      env: "test",
      errorCode: null,
      event: "http.request.completed",
      i18nKey: null,
      itemId: ITEM_ID,
      level: "info",
      method: "POST",
      route: `/${FIXTURES_PREFIX}/items/:id`,
      service: expect.any(String),
      slow: false,
      spanId: null,
      statusCode: 201,
      tenantId: null,
      traceId: null,
      userId: null,
    });
    expect(line?.note).toBe("n".repeat(MAX_LOG_STRING_LENGTH));
    expect(line?.tags).toHaveLength(10);
  });

  it("never logs the body, the password or raw headers", async () => {
    await request({
      headers: { authorization: SECRET_TOKEN },
      method: "POST",
      payload: { note: "ok", password: SECRET_PASSWORD },
      url: `/${FIXTURES_PREFIX}/items/${ITEM_ID}`,
    });

    expect(capture.canonical()).toHaveLength(1);
    expect(capture.raw).not.toContain(SECRET_PASSWORD);
    expect(capture.raw).not.toContain("t308a-secret-token");
    expect(capture.raw).not.toContain("authorization");
    expect(capture.raw).not.toContain("headers");
    expect(capture.raw).not.toContain('"body"');
  });

  it("logs a Left 404 as info with errorCode and i18nKey, without stack", async () => {
    await request({
      method: "GET",
      url: `/${FIXTURES_PREFIX}/users/${ITEM_ID}`,
    });

    const [line] = capture.canonical();
    expect(capture.canonical()).toHaveLength(1);
    expect(line).toMatchObject({
      errorCode: "COMMON.RESOURCE_NOT_FOUND",
      i18nKey: "errors.common.resource_not_found",
      level: "info",
      route: `/${FIXTURES_PREFIX}/users/:id`,
      statusCode: 404,
    });
    expect(line).not.toHaveProperty("err");
    expect(capture.raw).not.toContain("stack");
  });

  it("logs a 403 as warn", async () => {
    await request({
      method: "GET",
      url: `/${FIXTURES_PREFIX}/items/forbidden`,
    });

    expect(capture.canonical()).toEqual([
      expect.objectContaining({
        errorCode: "COMMON.NOT_ALLOWED",
        level: "warn",
        statusCode: 403,
      }),
    ]);
    expect(capture.raw).not.toContain("stack");
  });

  it("logs an unhandled exception as error with err.stack", async () => {
    await request({ method: "GET", url: `/${FIXTURES_PREFIX}/crash` });

    const [line] = capture.canonical();
    expect(capture.canonical()).toHaveLength(1);
    expect(line).toMatchObject({
      err: { stack: expect.stringContaining("Error"), type: "Error" },
      errorCode: "COMMON.INTERNAL_ERROR",
      level: "error",
      statusCode: 500,
    });
  });

  it("logs an unknown route (404 before the Nest pipeline) with route null", async () => {
    await request({ method: "GET", url: `/unknown/${ITEM_ID}?token=t308a` });

    expect(capture.canonical()).toEqual([
      expect.objectContaining({
        errorCode: "COMMON.ROUTE_NOT_FOUND",
        level: "info",
        route: null,
        statusCode: 404,
      }),
    ]);
    expect(capture.raw).not.toContain(ITEM_ID);
  });

  it("does not log GET /health/live 200", async () => {
    const response = await request({ method: "GET", url: "/health/live" });

    expect(response.statusCode).toBe(200);
    expect(capture.lines).toEqual([]);
  });

  it("logs a 500 forced on an infra route", async () => {
    live.mockImplementationOnce((): never => {
      throw new Error("forced health failure");
    });

    const response = await request({ method: "GET", url: "/health/live" });

    expect(response.statusCode).toBe(500);
    expect(capture.canonical()).toEqual([
      expect.objectContaining({
        level: "error",
        route: "/health/live",
        statusCode: 500,
      }),
    ]);
  });
});
