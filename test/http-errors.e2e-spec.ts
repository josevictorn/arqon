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
const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const problemShape = (status: number, title: string, code: string) => ({
  code,
  correlationId: expect.stringMatching(UUID_V7),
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
      detail: "The requested route does not exist.",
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
      detail: "User '0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b' was not found.",
      instance: `/${FIXTURES_PREFIX}/users/0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b`,
    });
    expect(response.body).not.toContain("stack");
  });

  describe("detail translated by Accept-Language", () => {
    const USER_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b";
    const EN_DETAIL = `User '${USER_ID}' was not found.`;
    const PT_BR_DETAIL = `User '${USER_ID}' não foi encontrado.`;

    const detailFor = async (acceptLanguage?: string): Promise<string> => {
      const response = await app.inject({
        headers:
          acceptLanguage === undefined
            ? {}
            : { "accept-language": acceptLanguage },
        method: "GET",
        url: `/${FIXTURES_PREFIX}/users/${USER_ID}`,
      });
      expect(response.json()).toMatchObject({
        code: "COMMON.RESOURCE_NOT_FOUND",
      });
      return response.json<{ detail: string }>().detail;
    };

    it.each([
      ["pt-BR", PT_BR_DETAIL],
      ["pt", PT_BR_DETAIL],
      ["pt-BR,pt;q=0.9,en;q=0.8", PT_BR_DETAIL],
      ["en", EN_DETAIL],
      ["en-US", EN_DETAIL],
      ["fr", EN_DETAIL],
    ])(
      "answers Accept-Language %s with the interpolated detail",
      async (header, detail) => {
        expect(await detailFor(header)).toBe(detail);
      }
    );

    it("answers in en when there is no Accept-Language", async () => {
      expect(await detailFor()).toBe(EN_DETAIL);
    });

    it("translates platform errors too (unknown route)", async () => {
      const response = await app.inject({
        headers: { "accept-language": "pt-BR" },
        method: "GET",
        url: "/rota-inexistente",
      });

      expect(response.json()).toMatchObject({
        code: "COMMON.ROUTE_NOT_FOUND",
        detail: "A rota solicitada não existe.",
      });
    });

    it("translates errors raised while parsing the body (invalid JSON)", async () => {
      const response = await app.inject({
        headers: {
          "accept-language": "pt-BR",
          "content-type": "application/json",
        },
        method: "POST",
        payload: '{"name": ',
        url: `/${FIXTURES_PREFIX}/echo`,
      });

      expect(response.json()).toMatchObject({
        code: "COMMON.MALFORMED_REQUEST",
        detail: "O corpo da requisição está malformado.",
      });
    });

    it("translates the generic 500 detail", async () => {
      const response = await app.inject({
        headers: { "accept-language": "pt-BR" },
        method: "GET",
        url: `/${FIXTURES_PREFIX}/crash`,
      });

      expect(response.json()).toMatchObject({
        code: "COMMON.INTERNAL_ERROR",
        detail: "Ocorreu um erro inesperado. Tente novamente mais tarde.",
      });
    });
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
      detail: "An unexpected error occurred. Please try again later.",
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
