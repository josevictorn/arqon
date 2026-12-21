import pino from "pino";
import type { ReadonlyEnv } from "@/shared/infra/config/env.service";
import { activeSpanIds } from "@/shared/infra/observability/tracing/active-span";

/** Keys whose value never reaches a log line (ADR-0006 rule 4, ADR-0013). */
export const REDACTED_LOG_KEYS = [
  "password",
  "token",
  "authorization",
  "cookie",
  "creditCard",
  "secret",
] as const;

export const REDACTED_VALUE = "[REDACTED]";

/** Each key at the root and nested up to two levels (`*.password`, `*.*.password`). */
export const REDACT_PATHS: readonly string[] = REDACTED_LOG_KEYS.flatMap(
  (key) => [key, `*.${key}`, `*.*.${key}`]
);

export type PinoOptionsEnv = Pick<
  ReadonlyEnv,
  "LOG_LEVEL" | "NODE_ENV" | "OTEL_SERVICE_NAME"
>;

/**
 * Options of the one Pino logger of the process. `level` as its label
 * (`"info"`, not `30`) and ISO timestamps; `service` / `env` are the only
 * low-cardinality fields meant for Loki stream labels (ADR-0013 §4.4).
 * Every line written inside a span carries its `traceId` / `spanId`
 * (T3.08b); fields of the log call itself win over the mixin.
 */
export const buildPinoOptions = (env: PinoOptionsEnv): pino.LoggerOptions => ({
  base: { env: env.NODE_ENV, service: env.OTEL_SERVICE_NAME },
  formatters: {
    level: (label) => ({ level: label }),
  },
  level: env.LOG_LEVEL,
  mixin: () => activeSpanIds() ?? {},
  redact: { censor: REDACTED_VALUE, paths: [...REDACT_PATHS] },
  serializers: { err: pino.stdSerializers.err },
  timestamp: pino.stdTimeFunctions.isoTime,
});

/** Synchronous stdout: every line is written before the call returns. */
export const createStdoutDestination = (): pino.DestinationStream =>
  pino.destination({ dest: 1, sync: true });

/**
 * Where the lines go: stdout, or `pino-pretty` (devDependency) in
 * development. Never a network transport: OTLP shipping is a second stream
 * on the same lines (`withOtlpLogStream`, ADR-0034).
 */
export const createLogDestination = (
  nodeEnv: ReadonlyEnv["NODE_ENV"]
): pino.DestinationStream =>
  nodeEnv === "development"
    ? pino.transport({ options: { colorize: true }, target: "pino-pretty" })
    : createStdoutDestination();

export const createPinoLogger = (
  env: PinoOptionsEnv,
  destination: pino.DestinationStream
): pino.Logger => pino(buildPinoOptions(env), destination);
