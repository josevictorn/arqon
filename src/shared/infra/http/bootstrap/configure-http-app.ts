import helmet from "@fastify/helmet";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type pino from "pino";
import { EnvService } from "@/shared/infra/config/env.service";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { CORRELATION_ID_HEADER } from "@/shared/infra/http/context/correlation-id";
import { registerRequestContextHooks } from "@/shared/infra/http/context/register-request-context-hooks";
import { setupApiDocs } from "@/shared/infra/http/openapi/setup-api-docs";
import { RATE_LIMIT_HEADERS } from "@/shared/infra/http/rate-limit/rate-limit.guard";
import { registerCanonicalHttpLogHook } from "@/shared/infra/observability/logging/canonical-http-log";
import { NestPinoLogger } from "@/shared/infra/observability/logging/nest-pino-logger";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import {
  HttpServerMetrics,
  registerHttpMetricsHook,
} from "@/shared/infra/observability/metrics/http-server-metrics";

/** Request headers a browser client may send cross-origin. */
export const CORS_ALLOWED_HEADERS = [
  "accept",
  "accept-language",
  "authorization",
  "content-type",
  "x-correlation-id",
  "x-organization-id",
] as const;

/** Response headers a browser client may read cross-origin. */
export const CORS_EXPOSED_HEADERS = [
  CORRELATION_ID_HEADER,
  RATE_LIMIT_HEADERS.limit,
  RATE_LIMIT_HEADERS.remaining,
  RATE_LIMIT_HEADERS.reset,
  RATE_LIMIT_HEADERS.retryAfter,
] as const;

/**
 * HTTP configuration shared by `main.ts` and the e2e tests, so tests run the
 * production setup. Call it before `app.init()` / `app.listen()`.
 * Helmet keeps its default CSP; only `/docs` (Scalar) relaxes it, per route.
 * Every request runs inside a `RequestContext` (T3.05b) and ends with one
 * canonical log line (T3.08a) and one latency observation (T3.08c); Nest's
 * own logs go through Pino.
 */
export const configureHttpApp = async (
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
  app.enableCors({
    allowedHeaders: [...CORS_ALLOWED_HEADERS],
    credentials: true,
    exposedHeaders: [...CORS_EXPOSED_HEADERS],
    origin: [...env.get("CORS_ORIGINS")],
  });
  setupApiDocs(app);
};
