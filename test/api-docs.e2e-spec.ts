import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";

const PROBLEM_JSON = "application/problem+json; charset=utf-8";

/** Helmet default CSP, as served before T3.04 (only `/docs` may differ). */
const DEFAULT_CSP =
  "default-src 'self';base-uri 'self';font-src 'self' https: data:;" +
  "form-action 'self';frame-ancestors 'self';img-src 'self' data:;" +
  "object-src 'none';script-src 'self';script-src-attr 'none';" +
  "style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests";

const NONCE = /'nonce-(?<value>[^']+)'/u;
const INLINE_SCRIPT = /script-src[^;]*'unsafe-inline'/u;
const SEMVER = /^\d+\.\d+\.\d+/u;
const PROBLEM_REF = { $ref: "#/components/schemas/ProblemDetails" };
const VALIDATION_PROBLEM_REF = {
  $ref: "#/components/schemas/ValidationProblemDetails",
};

interface OpenApiJson {
  components: Record<string, unknown>;
  info: { title: string; version: string };
  paths: Record<string, unknown>;
}

describe("API docs (T3.04)", () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await createHttpTestApp([HttpFixturesModule]);
  });

  afterAll(async () => {
    await app.close();
  });

  const openApi = async (): Promise<OpenApiJson> => {
    const response = await app.inject({
      method: "GET",
      url: "/docs/openapi.json",
    });
    expect(response.statusCode).toBe(200);
    return response.json<OpenApiJson>();
  };

  it("serves the Scalar API Reference at GET /docs", async () => {
    const response = await app.inject({ method: "GET", url: "/docs" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("/docs/openapi.json");
    expect(response.body).toContain(`<title>${process.env.APP_NAME}</title>`);
  });

  it("relaxes the CSP only on /docs, with a per-request script nonce", async () => {
    const first = await app.inject({ method: "GET", url: "/docs" });
    const second = await app.inject({ method: "GET", url: "/docs" });
    const csp = String(first.headers["content-security-policy"]);
    const nonce = NONCE.exec(csp)?.groups?.value;

    expect(csp).toContain("script-src 'self' https://cdn.jsdelivr.net 'nonce-");
    expect(csp).not.toMatch(INLINE_SCRIPT);
    expect(nonce).toBeDefined();
    expect(first.body).toContain(`nonce="${nonce}"`);
    expect(second.headers["content-security-policy"]).not.toBe(csp);
  });

  it("keeps the CSP of the other routes as before the task", async () => {
    const health = await app.inject({ method: "GET", url: "/health/live" });
    const json = await app.inject({ method: "GET", url: "/docs/openapi.json" });

    expect(health.headers["content-security-policy"]).toBe(DEFAULT_CSP);
    expect(json.headers["content-security-policy"]).toBe(DEFAULT_CSP);
  });

  it("documents title, version, security schemes and the error schemas", async () => {
    const document = await openApi();

    expect(document.info.title).toBe(process.env.APP_NAME);
    expect(document.info.version).toMatch(SEMVER);
    expect(document.components).toMatchObject({
      schemas: {
        ProblemDetails: {
          additionalProperties: false,
          properties: {
            code: { type: "string" },
            traceId: { nullable: true, type: "string" },
            type: { enum: ["about:blank"] },
          },
          required: expect.arrayContaining([
            "code",
            "detail",
            "status",
            "traceId",
          ]),
          type: "object",
        },
        ValidationProblemDetails: {
          properties: {
            code: { enum: ["COMMON.VALIDATION_FAILED"] },
            errors: {
              items: {
                properties: {
                  code: { type: "string" },
                  message: { type: "string" },
                  path: { type: "string" },
                },
              },
              type: "array",
            },
          },
        },
      },
      securitySchemes: {
        bearer: { bearerFormat: "JWT", scheme: "bearer", type: "http" },
        organization: {
          in: "header",
          name: "X-Organization-Id",
          type: "apiKey",
        },
      },
    });
  });

  it("generates the DTO schema from Zod only (describe, optional, UUIDv7)", async () => {
    const { components } = await openApi();

    expect(components).toMatchObject({
      schemas: {
        CreateWidgetDto: {
          properties: {
            name: {
              description: "Display name of the widget",
              maxLength: 80,
              minLength: 3,
              type: "string",
            },
            ownerId: {
              format: "uuid",
              pattern: expect.stringContaining("-7[0-9a-fA-F]{3}-"),
              type: "string",
            },
            quantity: { type: "integer" },
            tags: { description: "Optional labels", type: "array" },
          },
          required: ["name", "ownerId", "quantity"],
          type: "object",
        },
      },
    });
  });

  it("uses ProblemDetails as the error response of every operation", async () => {
    const { paths } = await openApi();
    const problemJson = (schema: unknown) => ({
      content: { "application/problem+json": { schema } },
    });

    expect(paths).toMatchObject({
      [`/${FIXTURES_PREFIX}/widgets`]: {
        post: {
          responses: {
            400: problemJson({
              anyOf: [VALIDATION_PROBLEM_REF, PROBLEM_REF],
            }),
            default: problemJson(PROBLEM_REF),
          },
        },
      },
      "/health/live": {
        get: { responses: { default: problemJson(PROBLEM_REF) } },
      },
    });
    expect(paths["/health/live"]).not.toHaveProperty("get.responses.400");
  });

  it("documents the 503 of /health/ready with its own shape and leaves /metrics out (T3.08c)", async () => {
    const { paths } = await openApi();
    const READY_REF = { $ref: "#/components/schemas/ReadyResponseDto" };

    expect(paths).not.toHaveProperty("/metrics");
    expect(paths["/health/ready"]).toMatchObject({
      get: {
        responses: {
          200: { content: { "application/json": { schema: READY_REF } } },
          503: { content: { "application/json": { schema: READY_REF } } },
        },
      },
    });
  });
});

describe("API docs disabled (API_DOCS_ENABLED=false)", () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    vi.stubEnv("API_DOCS_ENABLED", "false");
    app = await createHttpTestApp();
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it.each(["/docs", "/docs/openapi.json"])(
    "answers GET %s with 404 Problem Details",
    async (url) => {
      const response = await app.inject({ method: "GET", url });

      expect(response.statusCode).toBe(404);
      expect(response.headers["content-type"]).toBe(PROBLEM_JSON);
      expect(response.json()).toMatchObject({ code: "COMMON.ROUTE_NOT_FOUND" });
    }
  );
});
