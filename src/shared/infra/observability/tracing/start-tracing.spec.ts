import { afterEach, describe, expect, it, vi } from "vitest";
import {
  otlpTracesUrl,
  shutdownTracing,
  startTracing,
  type TracingEnv,
  type TracingSdk,
} from "./start-tracing";

const ENV: TracingEnv = {
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
  OTEL_SDK_DISABLED: false,
  OTEL_SERVICE_NAME: "acme-api",
};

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
