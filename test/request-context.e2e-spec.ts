import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HTTP_BODY_LIMIT_BYTES } from "@/shared/infra/http/bootstrap/create-fastify-adapter";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";

const ALLOWED_ORIGIN = "http://allowed.test";
const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

describe("RequestContext per HTTP request", () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    vi.stubEnv("CORS_ORIGINS", ALLOWED_ORIGIN);
    app = await createHttpTestApp([HttpFixturesModule]);
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it("gives an injected service the same correlation id as the response header", async () => {
    const response = await app.inject({
      headers: { "user-agent": "e2e-agent" },
      method: "GET",
      url: `/${FIXTURES_PREFIX}/context`,
    });
    const correlationId = response.headers["x-correlation-id"];

    expect(response.statusCode).toBe(200);
    expect(correlationId).toMatch(UUID_V7);
    expect(response.json()).toEqual({
      actor: {
        actorId: null,
        actorType: "ANONYMOUS",
        ipAddress: "127.0.0.1",
        userAgent: "e2e-agent",
      },
      correlationId,
      tenantId: null,
    });
  });

  it("keeps the context after the body is parsed (POST)", async () => {
    const response = await app.inject({
      headers: { "x-correlation-id": "post-1" },
      method: "POST",
      payload: { name: "widget" },
      url: `/${FIXTURES_PREFIX}/context`,
    });

    expect(response.json()).toMatchObject({ correlationId: "post-1" });
  });

  it("echoes a valid x-correlation-id", async () => {
    const response = await app.inject({
      headers: { "x-correlation-id": "client-req_42.a" },
      method: "GET",
      url: `/${FIXTURES_PREFIX}/context`,
    });

    expect(response.headers["x-correlation-id"]).toBe("client-req_42.a");
    expect(response.json()).toMatchObject({ correlationId: "client-req_42.a" });
  });

  it.each([
    ["500 chars", "a".repeat(500)],
    ["a space", "abc def"],
  ])(
    "replaces an x-correlation-id with %s by a UUIDv7",
    async (_case, header) => {
      const response = await app.inject({
        headers: { "x-correlation-id": header },
        method: "GET",
        url: `/${FIXTURES_PREFIX}/context`,
      });
      const correlationId = response.headers["x-correlation-id"];

      expect(correlationId).toMatch(UUID_V7);
      expect(response.json()).toMatchObject({ correlationId });
    }
  );

  it("never mixes the contexts of concurrent requests", async () => {
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        app.inject({
          headers: { "x-correlation-id": `concurrent-${index}` },
          method: "GET",
          url: `/${FIXTURES_PREFIX}/context`,
        })
      )
    );

    responses.forEach((response, index) => {
      expect(response.json()).toMatchObject({
        correlationId: `concurrent-${index}`,
      });
    });
  });

  it("lets a browser read x-correlation-id cross-origin", async () => {
    const response = await app.inject({
      headers: { origin: ALLOWED_ORIGIN },
      method: "GET",
      url: "/health/live",
    });

    expect(response.headers["access-control-expose-headers"]).toContain(
      "x-correlation-id"
    );
  });

  describe("Problem Details carries the correlation id of the header", () => {
    it.each([
      ["unknown route (404)", { method: "GET", url: "/rota-inexistente" }],
      [
        "Left<DomainError> (404)",
        {
          method: "GET",
          url: `/${FIXTURES_PREFIX}/users/0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b`,
        },
      ],
      [
        "unexpected error (500)",
        { method: "GET", url: `/${FIXTURES_PREFIX}/crash` },
      ],
      [
        "validation (400)",
        { method: "GET", url: `/${FIXTURES_PREFIX}/widgets/not-a-uuid` },
      ],
      [
        "invalid JSON (400)",
        {
          headers: { "content-type": "application/json" },
          method: "POST",
          payload: '{"name": ',
          url: `/${FIXTURES_PREFIX}/echo`,
        },
      ],
      [
        "body over the limit (413)",
        {
          headers: { "content-type": "application/json" },
          method: "POST",
          payload: JSON.stringify({ data: "x".repeat(HTTP_BODY_LIMIT_BYTES) }),
          url: `/${FIXTURES_PREFIX}/echo`,
        },
      ],
      [
        "unsupported media type (415)",
        {
          headers: { "content-type": "application/xml" },
          method: "POST",
          payload: "<a/>",
          url: `/${FIXTURES_PREFIX}/echo`,
        },
      ],
    ] as const)("%s", async (_case, request) => {
      const response = await app.inject(request);
      const correlationId = response.headers["x-correlation-id"];

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(correlationId).toMatch(UUID_V7);
      expect(response.json()).toMatchObject({ correlationId });
    });

    it("echoes the client's id in the error body too", async () => {
      const response = await app.inject({
        headers: { "x-correlation-id": "client-err-1" },
        method: "GET",
        url: "/rota-inexistente",
      });

      expect(response.headers["x-correlation-id"]).toBe("client-err-1");
      expect(response.json()).toMatchObject({ correlationId: "client-err-1" });
    });
  });
});
