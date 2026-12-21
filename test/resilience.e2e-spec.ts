import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RESILIENCE_EVENTS } from "@/shared/infra/resilience/resilience-policy";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FAKE_PROVIDER_INTEGRATION,
  FakeProviderAdapter,
  FIXTURES_PREFIX,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";
import { LogCapture } from "@/test/support/log-capture";

const BASE = `/${FIXTURES_PREFIX}/resilience/charge`;
const ENGLISH_DETAIL =
  "The service is temporarily unavailable. Please try again later.";
const PT_BR_DETAIL =
  "O serviço está temporariamente indisponível. Tente novamente mais tarde.";

describe("Resilience: open circuit → 503 (T3.10, ADR-0035)", () => {
  const capture = new LogCapture();
  let app: NestFastifyApplication;
  let provider: FakeProviderAdapter;

  beforeAll(async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    app = await createHttpTestApp([HttpFixturesModule], {
      logDestination: capture.stream,
    });
    provider = app.get(FakeProviderAdapter);
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it("goes through the adapter while the circuit is closed", async () => {
    const response = await app.inject({ method: "GET", url: `${BASE}/ok` });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ charged: true });
  });

  it("answers 503 without Retry-After when the provider fails, and opens the circuit", async () => {
    capture.clear();

    const response = await app.inject({ method: "GET", url: `${BASE}/fail` });
    await LogCapture.settle();

    expect(response.statusCode).toBe(503);
    expect(response.headers["retry-after"]).toBeUndefined();
    expect(response.json()).toMatchObject({
      code: "COMMON.SERVICE_UNAVAILABLE",
      detail: ENGLISH_DETAIL,
    });
    expect(
      capture.lines.filter(
        (line) => line.event === RESILIENCE_EVENTS.circuitOpened
      )
    ).toEqual([
      expect.objectContaining({
        integration: FAKE_PROVIDER_INTEGRATION,
        level: "error",
        operation: "charge",
      }),
    ]);
  });

  it("answers 503 COMMON.SERVICE_UNAVAILABLE, translated, with Retry-After, without calling the provider", async () => {
    const callsBefore = provider.calls;

    const response = await app.inject({
      headers: { "accept-language": "pt-BR" },
      method: "GET",
      url: `${BASE}/ok`,
    });
    await LogCapture.settle();

    expect(provider.calls).toBe(callsBefore);
    expect(response.statusCode).toBe(503);
    expect(response.headers["content-type"]).toBe(
      "application/problem+json; charset=utf-8"
    );
    expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(29);
    expect(Number(response.headers["retry-after"])).toBeLessThanOrEqual(30);
    expect(response.json()).toMatchObject({
      code: "COMMON.SERVICE_UNAVAILABLE",
      detail: PT_BR_DETAIL,
      status: 503,
      title: "Service Unavailable",
    });
    expect(response.body).not.toContain(FAKE_PROVIDER_INTEGRATION);
    expect(capture.canonical().at(-1)).toMatchObject({
      errorCode: "COMMON.SERVICE_UNAVAILABLE",
      level: "error",
      statusCode: 503,
    });
  });
});
