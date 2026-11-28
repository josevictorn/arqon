import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HTTP_BODY_LIMIT_BYTES } from "@/shared/infra/http/bootstrap/create-fastify-adapter";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";

const PROBLEM_JSON = "application/problem+json; charset=utf-8";
const ALLOWED_ORIGIN = "http://allowed.test";
const ISO_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

const problemShape = (status: number, title: string, code: string) => ({
  code,
  correlationId: null,
  detail: expect.any(String),
  instance: expect.any(String),
  status,
  timestamp: expect.stringMatching(ISO_UTC_TIMESTAMP),
  title,
  traceId: null,
  type: "about:blank",
});

describe("HTTP layer", () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    vi.stubEnv("CORS_ORIGINS", ALLOWED_ORIGIN);
    app = await createHttpTestApp([HttpFixturesModule]);
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it("answers an unknown route with 404 COMMON.ROUTE_NOT_FOUND", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/rota-inexistente?token=abc",
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toBe(PROBLEM_JSON);
    expect(response.json()).toEqual({
      ...problemShape(404, "Not Found", "COMMON.ROUTE_NOT_FOUND"),
      detail: "errors.common.route_not_found",
      instance: "/rota-inexistente",
    });
  });

  it("turns a Left<ResourceNotFoundError> into 404 COMMON.RESOURCE_NOT_FOUND", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/${FIXTURES_PREFIX}/users/0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toBe(PROBLEM_JSON);
    expect(response.json()).toEqual({
      ...problemShape(404, "Not Found", "COMMON.RESOURCE_NOT_FOUND"),
      detail: "errors.common.resource_not_found",
      instance: `/${FIXTURES_PREFIX}/users/0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b`,
    });
    expect(response.body).not.toContain("stack");
  });

  it("returns the Right value of unwrapOrThrow as a normal 200", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/${FIXTURES_PREFIX}/users/existing`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: "existing" });
  });

  it("answers an unhandled exception with 500 without leaking its message", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/${FIXTURES_PREFIX}/crash`,
    });

    expect(response.statusCode).toBe(500);
    expect(response.headers["content-type"]).toBe(PROBLEM_JSON);
    expect(response.json()).toEqual({
      ...problemShape(500, "Internal Server Error", "COMMON.INTERNAL_ERROR"),
      detail: "errors.common.internal_error",
    });
    expect(response.body).not.toContain("secret");
    expect(response.body).not.toContain("stack");
  });

  it("answers an invalid JSON body with 400 COMMON.MALFORMED_REQUEST", async () => {
    const response = await app.inject({
      headers: { "content-type": "application/json" },
      method: "POST",
      payload: '{"name": ',
      url: `/${FIXTURES_PREFIX}/echo`,
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers["content-type"]).toBe(PROBLEM_JSON);
    expect(response.json()).toMatchObject({ code: "COMMON.MALFORMED_REQUEST" });
  });

  it("answers a body over the limit with 413 COMMON.PAYLOAD_TOO_LARGE", async () => {
    const response = await app.inject({
      headers: { "content-type": "application/json" },
      method: "POST",
      payload: JSON.stringify({ data: "x".repeat(HTTP_BODY_LIMIT_BYTES) }),
      url: `/${FIXTURES_PREFIX}/echo`,
    });

    expect(response.statusCode).toBe(413);
    expect(response.headers["content-type"]).toBe(PROBLEM_JSON);
    expect(response.json()).toMatchObject({ code: "COMMON.PAYLOAD_TOO_LARGE" });
  });

  it("answers an unsupported content type with 415 COMMON.UNSUPPORTED_MEDIA_TYPE", async () => {
    const response = await app.inject({
      headers: { "content-type": "application/xml" },
      method: "POST",
      payload: "<a/>",
      url: `/${FIXTURES_PREFIX}/echo`,
    });

    expect(response.statusCode).toBe(415);
    expect(response.json()).toMatchObject({
      code: "COMMON.UNSUPPORTED_MEDIA_TYPE",
    });
  });

  it("sends the Helmet security headers", async () => {
    const response = await app.inject({ method: "GET", url: "/health/live" });

    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-security-policy"]).toBeDefined();
  });

  it("allows a CORS preflight from an origin in CORS_ORIGINS", async () => {
    const response = await app.inject({
      headers: {
        "access-control-request-headers": "x-organization-id,x-correlation-id",
        "access-control-request-method": "POST",
        origin: ALLOWED_ORIGIN,
      },
      method: "OPTIONS",
      url: "/health/live",
    });

    expect(response.headers["access-control-allow-origin"]).toBe(
      ALLOWED_ORIGIN
    );
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
    expect(response.headers["access-control-allow-headers"]).toContain(
      "x-organization-id"
    );
  });

  it("does not allow a CORS preflight from an origin outside CORS_ORIGINS", async () => {
    const response = await app.inject({
      headers: {
        "access-control-request-method": "GET",
        origin: "http://evil.test",
      },
      method: "OPTIONS",
      url: "/health/live",
    });

    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
