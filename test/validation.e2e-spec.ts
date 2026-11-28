import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";

const PROBLEM_JSON = "application/problem+json; charset=utf-8";
const UUID_V4 = "9b2f4c1e-8d3a-4f6b-9c7e-2a1b3c4d5e6f";

describe("Zod validation (T3.04)", () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await createHttpTestApp([HttpFixturesModule]);
  });

  afterAll(async () => {
    await app.close();
  });

  const postWidget = (payload: unknown, acceptLanguage?: string) =>
    app.inject({
      headers:
        acceptLanguage === undefined
          ? {}
          : { "accept-language": acceptLanguage },
      method: "POST",
      payload: payload as Record<string, unknown>,
      url: `/${FIXTURES_PREFIX}/widgets`,
    });

  const INVALID_WIDGET = {
    name: "ab",
    ownerId: UUID_V4,
    quantity: "3",
    tags: [{ label: "" }],
  };

  it("answers an invalid body with 400 COMMON.VALIDATION_FAILED and one error per field", async () => {
    const response = await postWidget(INVALID_WIDGET);

    expect(response.statusCode).toBe(400);
    expect(response.headers["content-type"]).toBe(PROBLEM_JSON);
    const body = response.json<{
      errors: { code: string; message: string; path: string }[];
    }>();
    expect(body).toMatchObject({
      code: "COMMON.VALIDATION_FAILED",
      detail: "The request is invalid. Check the errors field for details.",
      instance: `/${FIXTURES_PREFIX}/widgets`,
      status: 400,
      title: "Bad Request",
      type: "about:blank",
    });
    expect(
      body.errors
        .map(({ code, path }) => ({ code, path }))
        .sort((a, b) => a.path.localeCompare(b.path))
    ).toEqual([
      { code: "too_small", path: "name" },
      { code: "invalid_format", path: "ownerId" },
      { code: "invalid_type", path: "quantity" },
      { code: "too_small", path: "tags.0.label" },
    ]);
    expect(body.errors.every(({ message }) => message.length > 0)).toBe(true);
    expect(response.body).not.toContain("stack");
  });

  it("reports a missing required field by its path", async () => {
    const response = await postWidget({ name: "Widget", quantity: 1 });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      errors: [{ code: "invalid_type", path: "ownerId" }],
    });
  });

  it.each([
    ["pt-BR", "A requisição é inválida. Veja o campo errors para os detalhes."],
    ["en", "The request is invalid. Check the errors field for details."],
  ])("translates detail for Accept-Language %s", async (language, detail) => {
    const response = await postWidget(INVALID_WIDGET, language);

    expect(response.json()).toMatchObject({
      code: "COMMON.VALIDATION_FAILED",
      detail,
    });
  });

  it("passes a valid body to the controller", async () => {
    const widget = {
      name: "Widget",
      ownerId: UniqueEntityID.create().toString(),
      quantity: 2,
    };

    const response = await postWidget(widget);

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual(widget);
  });

  it("keeps COMMON.MALFORMED_REQUEST (no errors) for invalid JSON", async () => {
    const response = await app.inject({
      headers: { "content-type": "application/json" },
      method: "POST",
      payload: '{"name": ',
      url: `/${FIXTURES_PREFIX}/widgets`,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "COMMON.MALFORMED_REQUEST" });
    expect(response.json()).not.toHaveProperty("errors");
  });

  describe(":id param (UUIDv7)", () => {
    it("rejects a UUIDv4 with 400 COMMON.VALIDATION_FAILED on path id", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/${FIXTURES_PREFIX}/widgets/${UUID_V4}`,
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toBe(PROBLEM_JSON);
      expect(response.json()).toMatchObject({
        code: "COMMON.VALIDATION_FAILED",
        errors: [{ code: "invalid_format", path: "id" }],
      });
    });

    it("accepts a UUIDv7", async () => {
      const id = UniqueEntityID.create().toString();

      const response = await app.inject({
        method: "GET",
        url: `/${FIXTURES_PREFIX}/widgets/${id}`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ id });
    });
  });

  it("leaves errors out of every other error", async () => {
    const response = await app.inject({ method: "GET", url: "/nope" });

    expect(response.json()).not.toHaveProperty("errors");
  });
});
