import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHttpTestApp } from "@/test/support/create-http-test-app";

describe("GET /health/live", () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await createHttpTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("returns status ok", async () => {
    const response = await app.inject({ method: "GET", url: "/health/live" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });
});
