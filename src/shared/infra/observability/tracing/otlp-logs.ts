import type { Env } from "@/shared/infra/config/env.schema";

export type OtlpLogsEnv = Pick<Env, "OTEL_LOGS_EXPORTER" | "OTEL_SDK_DISABLED">;

/**
 * Whether log lines also go out via OTLP (ADR-0034): `OTEL_LOGS_EXPORTER=otlp`
 * and the SDK on. Read by the SDK (log processors) and by the root logger
 * (the extra stream), so both sides agree. Kept apart from `start-tracing`
 * so the logger does not load the SDK to ask.
 */
export const isOtlpLogsEnabled = (env: OtlpLogsEnv): boolean =>
  !env.OTEL_SDK_DISABLED && env.OTEL_LOGS_EXPORTER === "otlp";
