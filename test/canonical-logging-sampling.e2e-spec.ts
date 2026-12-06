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
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
  SLOW_FIXTURE_DELAY_MS,
} from "@/test/support/http-fixtures.module";
import { LogCapture } from "@/test/support/log-capture";

const ITEM_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b";
const SLOW_THRESHOLD_MS = 50;

// Own file: `nestjs-pino` keeps one root logger per module graph.
describe("Canonical HTTP log sampling with LOG_READ_SAMPLE_RATE=0", () => {
  const capture = new LogCapture();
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
    vi.stubEnv("LOG_READ_SAMPLE_RATE", "0");
    vi.stubEnv("LOG_SLOW_THRESHOLD_MS", String(SLOW_THRESHOLD_MS));
    app = await createHttpTestApp([HttpFixturesModule], {
      logDestination: capture.stream,
    });
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    capture.clear();
  });

  it("drops a fast GET 200", async () => {
    const response = await request({
      method: "GET",
      url: `/${FIXTURES_PREFIX}/items/${ITEM_ID}`,
    });

    expect(response.statusCode).toBe(200);
    expect(capture.lines).toEqual([]);
  });

  it("keeps every POST", async () => {
    await request({
      method: "POST",
      payload: {},
      url: `/${FIXTURES_PREFIX}/items/${ITEM_ID}`,
    });

    expect(capture.canonical()).toEqual([
      expect.objectContaining({ level: "info", method: "POST" }),
    ]);
  });

  it("keeps a GET 404", async () => {
    await request({
      method: "GET",
      url: `/${FIXTURES_PREFIX}/users/${ITEM_ID}`,
    });

    expect(capture.canonical()).toEqual([
      expect.objectContaining({ level: "info", statusCode: 404 }),
    ]);
  });

  it("keeps a slow GET as warn with slow: true", async () => {
    expect(SLOW_FIXTURE_DELAY_MS).toBeGreaterThan(SLOW_THRESHOLD_MS);

    await request({
      method: "GET",
      url: `/${FIXTURES_PREFIX}/items/${ITEM_ID}/slow`,
    });

    const [line] = capture.canonical();
    expect(capture.canonical()).toHaveLength(1);
    expect(line).toMatchObject({
      level: "warn",
      route: `/${FIXTURES_PREFIX}/items/:id/slow`,
      slow: true,
      statusCode: 200,
    });
    expect(line?.durationMs).toBeGreaterThan(SLOW_THRESHOLD_MS);
  });
});
