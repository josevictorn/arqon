import { diag } from "@opentelemetry/api";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLogRecordProcessors,
  createTelemetryResource,
  otlpLogsUrl,
  otlpTracesUrl,
  shutdownTracing,
  startTracing,
  type TracingEnv,
  type TracingSdk,
} from "./start-tracing";

const ENV: TracingEnv = {
  NODE_ENV: "production",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
  OTEL_LOGS_EXPORTER: "none",
  OTEL_SDK_DISABLED: false,
  OTEL_SERVICE_NAME: "acme-api",
};

const SHORT_TIMEOUT_MS = 20;

const fakeSdk = () => {
  const sdk: TracingSdk = {
    shutdown: vi.fn(() => Promise.resolve()),
    start: vi.fn(),
  };
  return { createSdk: vi.fn(() => sdk), sdk };
};

describe("startTracing", () => {
  afterEach(async () => {
    await shutdownTracing();
  });

  it("starts nothing when OTEL_SDK_DISABLED=true", () => {
    const { createSdk } = fakeSdk();

    expect(startTracing({ ...ENV, OTEL_SDK_DISABLED: true }, createSdk)).toBe(
      false
    );
    expect(createSdk).not.toHaveBeenCalled();
  });

  it("starts the SDK built from the env, once per process", () => {
    const { createSdk, sdk } = fakeSdk();

    expect(startTracing(ENV, createSdk)).toBe(true);
    expect(startTracing(ENV, createSdk)).toBe(false);

    expect(createSdk).toHaveBeenCalledOnce();
    expect(createSdk).toHaveBeenCalledWith(ENV);
    expect(sdk.start).toHaveBeenCalledOnce();
  });

  it("flushes and stops the started SDK on shutdown, then may start again", async () => {
    const { createSdk, sdk } = fakeSdk();
    startTracing(ENV, createSdk);

    await shutdownTracing();
    await shutdownTracing();

    expect(sdk.shutdown).toHaveBeenCalledOnce();
    expect(startTracing(ENV, createSdk)).toBe(true);
  });

  it("shuts down as a no-op when tracing never started", async () => {
    await expect(shutdownTracing()).resolves.toBeUndefined();
  });

  it("never rejects when the flush fails (collector down): the failure goes to diag only", async () => {
    const failure = new Error("connect ECONNREFUSED 127.0.0.1:4318");
    const warn = vi.spyOn(diag, "warn").mockImplementation(() => undefined);
    startTracing(ENV, () => ({
      shutdown: () => Promise.reject(failure),
      start: vi.fn(),
    }));

    await expect(shutdownTracing()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(
      "OpenTelemetry SDK shutdown failed",
      failure
    );
    warn.mockRestore();
  });

  it("stops waiting for a flush that never ends after the timeout", async () => {
    startTracing(ENV, () => ({
      shutdown: () => new Promise<void>(() => undefined),
      start: vi.fn(),
    }));

    await expect(shutdownTracing(SHORT_TIMEOUT_MS)).resolves.toBeUndefined();
  });
});

describe("createLogRecordProcessors (ADR-0034)", () => {
  it.each([
    ["OTEL_LOGS_EXPORTER=none", { OTEL_LOGS_EXPORTER: "none" }],
    [
      "OTEL_SDK_DISABLED=true",
      { OTEL_LOGS_EXPORTER: "otlp", OTEL_SDK_DISABLED: true },
    ],
  ] as const)("creates no log exporter with %s", (_label, overrides) => {
    expect(createLogRecordProcessors({ ...ENV, ...overrides })).toEqual([]);
  });

  it("ships logs in OTLP batches with OTEL_LOGS_EXPORTER=otlp", async () => {
    const processors = createLogRecordProcessors({
      ...ENV,
      OTEL_LOGS_EXPORTER: "otlp",
    });

    expect(processors).toHaveLength(1);
    expect(processors[0]).toBeInstanceOf(BatchLogRecordProcessor);
    await Promise.all(processors.map((processor) => processor.shutdown()));
  });
});

describe("createTelemetryResource (ADR-0034)", () => {
  it("has only service.name and deployment.environment.name (the Loki stream labels)", () => {
    expect(createTelemetryResource(ENV).attributes).toEqual({
      "deployment.environment.name": "production",
      "service.name": "acme-api",
    });
  });
});

describe("otlpLogsUrl", () => {
  it.each([
    ["http://localhost:4318", "http://localhost:4318/v1/logs"],
    ["https://otlp.example.com/otlp/", "https://otlp.example.com/otlp/v1/logs"],
  ])("%s → %s", (endpoint, url) => {
    expect(otlpLogsUrl(endpoint)).toBe(url);
  });
});

describe("otlpTracesUrl", () => {
  it.each([
    ["http://localhost:4318", "http://localhost:4318/v1/traces"],
    ["http://localhost:4318/", "http://localhost:4318/v1/traces"],
    [
      "https://otlp.example.com/otlp",
      "https://otlp.example.com/otlp/v1/traces",
    ],
  ])("%s → %s", (endpoint, url) => {
    expect(otlpTracesUrl(endpoint)).toBe(url);
  });
});
