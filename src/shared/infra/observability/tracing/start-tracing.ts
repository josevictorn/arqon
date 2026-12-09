import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { NodeSDK } from "@opentelemetry/sdk-node";
import type { Env } from "@/shared/infra/config/env.schema";
import { createInstrumentations } from "./instrumentations";

export type TracingEnv = Pick<
  Env,
  "OTEL_EXPORTER_OTLP_ENDPOINT" | "OTEL_SDK_DISABLED" | "OTEL_SERVICE_NAME"
>;

/** What `startTracing` drives; `NodeSDK` in production, a fake in tests. */
export interface TracingSdk {
  readonly shutdown: () => Promise<void>;
  readonly start: () => void;
}

/** OTLP/HTTP signal path, appended to the base endpoint (OTLP spec). */
export const OTLP_TRACES_PATH = "/v1/traces";

const TRAILING_SLASHES = /\/+$/u;

/** `${endpoint}/v1/traces`, keeping any path prefix of the endpoint. */
export const otlpTracesUrl = (endpoint: string): string =>
  `${endpoint.replace(TRAILING_SLASHES, "")}${OTLP_TRACES_PATH}`;

/**
 * Traces only: OTLP (`http/protobuf`) in batches. Metrics are T3.08c
 * (Prometheus) and logs stay on stdout (T3.08a; OTLP logs are T3.08d), so
 * both are set empty here instead of being read from `OTEL_*_EXPORTER`.
 * Headers (`OTEL_EXPORTER_OTLP_HEADERS`), sampler and limits keep the
 * standard `OTEL_*` variables the SDK reads itself.
 */
export const createTracingSdk = (env: TracingEnv): TracingSdk =>
  new NodeSDK({
    instrumentations: createInstrumentations(),
    logRecordProcessors: [],
    metricReaders: [],
    serviceName: env.OTEL_SERVICE_NAME,
    traceExporter: new OTLPTraceExporter({
      url: otlpTracesUrl(env.OTEL_EXPORTER_OTLP_ENDPOINT),
    }),
  });

let activeSdk: TracingSdk | undefined;

/**
 * Starts the process-wide tracing SDK, once. Must run before `@nestjs/core`,
 * `fastify`, `@prisma/client`, `mongodb` and `ioredis` are loaded, or their
 * instrumentation stays off in silence: `src/instrumentation.ts` calls it,
 * preloaded with `node --require`.
 *
 * @returns whether an SDK was started (`false` when disabled or already on).
 */
export const startTracing = (
  env: TracingEnv,
  createSdk: (env: TracingEnv) => TracingSdk = createTracingSdk
): boolean => {
  if (env.OTEL_SDK_DISABLED || activeSdk !== undefined) {
    return false;
  }
  activeSdk = createSdk(env);
  activeSdk.start();
  return true;
};

/**
 * Flushes the pending spans and stops the SDK (graceful shutdown, after the
 * app is closed). A no-op when tracing never started.
 */
export const shutdownTracing = async (): Promise<void> => {
  const sdk = activeSdk;
  activeSdk = undefined;
  await sdk?.shutdown();
};
