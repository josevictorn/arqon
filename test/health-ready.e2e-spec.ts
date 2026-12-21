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
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import { LogCapture } from "@/test/support/log-capture";

describe("GET /health/ready with the core infra up (T3.08c)", () => {
  const capture = new LogCapture();
  let app: NestFastifyApplication;

  const request = async (url: string) => {
    const response = await app.inject({ method: "GET", url });
    await LogCapture.settle();
    return response;
  };

  beforeAll(async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    vi.stubEnv("LOG_READ_SAMPLE_RATE", "1");
    app = await createHttpTestApp([], { logDestination: capture.stream });
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    capture.clear();
  });

  it("answers 200 with the three checks up, without a log line", async () => {
    const response = await request("/health/ready");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      checks: { mongodb: "up", postgres: "up", redis: "up" },
      status: "ok",
    });
    expect(capture.lines).toEqual([]);
  });

  it("does not log GET /metrics 200", async () => {
    const response = await request("/metrics");

    expect(response.statusCode).toBe(200);
    expect(capture.lines).toEqual([]);
  });
});
