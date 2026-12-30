import helmet from "@fastify/helmet";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type pino from "pino";
import { EnvService } from "@/shared/infra/config/env.service";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { registerRequestContextHooks } from "@/shared/infra/http/context/register-request-context-hooks";
import { registerCanonicalHttpLogHook } from "@/shared/infra/observability/logging/canonical-http-log";
import { NestPinoLogger } from "@/shared/infra/observability/logging/nest-pino-logger";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import {
  HttpServerMetrics,
  registerHttpMetricsHook,
} from "@/shared/infra/observability/metrics/http-server-metrics";

/**
 * HTTP configuration every process shares, API and worker (T4.03a). Call it
 * before `app.init()` / `app.listen()`. Every request runs inside a
 * `RequestContext` (T3.05b) and ends with one canonical log line (T3.08a) and
 * one latency observation (T3.08c); Nest's own logs go through Pino. Helmet
 * keeps its default CSP.
 */
export const configureHttpPlatform = async (
  app: NestFastifyApplication
): Promise<void> => {
  const env = app.get(EnvService);
  const fastify = app.getHttpAdapter().getInstance();

  app.useLogger(app.get(NestPinoLogger));
  app.flushLogs();
  registerRequestContextHooks(fastify, app.get(AlsRequestContext));
  registerCanonicalHttpLogHook(
    fastify,
    app.get<symbol, pino.Logger>(ROOT_LOGGER),
    {
      readSampleRate: env.get("LOG_READ_SAMPLE_RATE"),
      slowThresholdMs: env.get("LOG_SLOW_THRESHOLD_MS"),
    }
  );
  registerHttpMetricsHook(fastify, app.get(HttpServerMetrics));
  await app.register(helmet);
};
