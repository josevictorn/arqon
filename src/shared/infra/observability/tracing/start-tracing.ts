import { setTimeout as sleep } from "node:timers/promises";
import { diag } from "@opentelemetry/api";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import {
  type Resource,
  resourceFromAttributes,
} from "@opentelemetry/resources";
import {
  BatchLogRecordProcessor,
  type LogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
  ATTR_SERVICE_NAME,
} from "@opentelemetry/semantic-conventions";
import type { Env } from "@/shared/infra/config/env.schema";
import { createInstrumentations } from "./instrumentations";
import { isOtlpLogsEnabled } from "./otlp-logs";

export type TracingEnv = Pick<
  Env,
  | "NODE_ENV"
  | "OTEL_EXPORTER_OTLP_ENDPOINT"
  | "OTEL_LOGS_EXPORTER"
  | "OTEL_SDK_DISABLED"
  | "OTEL_SERVICE_NAME"
>;

/** What `startTracing` drives; `NodeSDK` in production, a fake in tests. */
export interface TracingSdk {
  readonly shutdown: () => Promise<void>;
  readonly start: () => void;
}

/** OTLP/HTTP signal paths, appended to the base endpoint (OTLP spec). */
export const OTLP_TRACES_PATH = "/v1/traces";
export const OTLP_LOGS_PATH = "/v1/logs";

/**
 * Longest wait for the pending spans and log records on shutdown (ADR-0034):
 * with the collector down the exporters retry for ~9 s, and the process must
 * not hang on it.
 */
export const TELEMETRY_SHUTDOWN_TIMEOUT_MS = 2000;

const TRAILING_SLASHES = /\/+$/u;

const otlpUrl = (endpoint: string, path: string): string =>
  `${endpoint.replace(TRAILING_SLASHES, "")}${path}`;

/** `${endpoint}/v1/traces`, keeping any path prefix of the endpoint. */
export const otlpTracesUrl = (endpoint: string): string =>
  otlpUrl(endpoint, OTLP_TRACES_PATH);

/** `${endpoint}/v1/logs`, keeping any path prefix of the endpoint. */
export const otlpLogsUrl = (endpoint: string): string =>
  otlpUrl(endpoint, OTLP_LOGS_PATH);

/**
 * The only resource attributes (ADR-0034): both become Loki stream labels
 * (`service_name`, `deployment_environment_name`), so both have a handful of
 * values. Never `service.instance.id`, `host.*` or `process.*`.
 */
export const createTelemetryResource = (env: TracingEnv): Resource =>
  resourceFromAttributes({
    [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: env.NODE_ENV,
    [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME,
  });

/**
 * OTLP (`http/protobuf`) in batches when log shipping is on, nothing
 * otherwise. The batch queue is bounded (2048 records): with the collector
 * down the excess is dropped, never buffered without limit (ADR-0034).
 */
export const createLogRecordProcessors = (
  env: TracingEnv
): LogRecordProcessor[] =>
  isOtlpLogsEnabled(env)
    ? [
        new BatchLogRecordProcessor({
          exporter: new OTLPLogExporter({
            url: otlpLogsUrl(env.OTEL_EXPORTER_OTLP_ENDPOINT),
          }),
        }),
      ]
    : [];

/**
 * Traces in OTLP batches, and log records when `OTEL_LOGS_EXPORTER=otlp`
 * (fed by the root logger's `OtlpLogStream`, ADR-0034). Metrics are T3.08c
 * (Prometheus), so none here. Each signal is set explicitly instead of read
 * from `OTEL_*_EXPORTER`. Resource detection is off: the detectors add a
 * per-process `service.instance.id` (a new Loki stream per restart) and the
 * whole argv to every record; `OTEL_RESOURCE_ATTRIBUTES` is ignored with them.
 * Headers (`OTEL_EXPORTER_OTLP_HEADERS`), sampler and limits keep the
 * standard `OTEL_*` variables the SDK reads itself.
 */
export const createTracingSdk = (env: TracingEnv): TracingSdk =>
  new NodeSDK({
    autoDetectResources: false,
    instrumentations: createInstrumentations(),
    logRecordProcessors: createLogRecordProcessors(env),
    metricReaders: [],
    resource: createTelemetryResource(env),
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
 * Flushes the pending spans and log records and stops the SDK (graceful
 * shutdown, after the app is closed). Waits at most `timeoutMs` and never
 * rejects: an unreachable collector costs telemetry, not the exit code. The
 * failure goes to the OTel `diag` logger only (silent unless
 * `OTEL_LOG_LEVEL`). A no-op when tracing never started.
 */
export const shutdownTracing = async (
  timeoutMs: number = TELEMETRY_SHUTDOWN_TIMEOUT_MS
): Promise<void> => {
  const sdk = activeSdk;
  activeSdk = undefined;
  if (sdk === undefined) {
    return;
  }
  const flushed = sdk.shutdown().catch((error: unknown) => {
    diag.warn("OpenTelemetry SDK shutdown failed", error);
  });
  await Promise.race([flushed, sleep(timeoutMs, undefined, { ref: false })]);
};
