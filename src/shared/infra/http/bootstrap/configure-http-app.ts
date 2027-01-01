import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { WWW_AUTHENTICATE_HEADER } from "@/shared/infra/auth/jwt-auth.guard";
import { EnvService } from "@/shared/infra/config/env.service";
import { CORRELATION_ID_HEADER } from "@/shared/infra/http/context/correlation-id";
import { setupApiDocs } from "@/shared/infra/http/openapi/setup-api-docs";
import { RATE_LIMIT_HEADERS } from "@/shared/infra/http/rate-limit/rate-limit.guard";
import { configureHttpPlatform } from "./configure-http-platform";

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
  WWW_AUTHENTICATE_HEADER,
] as const;

/**
 * HTTP configuration shared by `main.ts` and the e2e tests, so tests run the
 * production setup. Call it before `app.init()` / `app.listen()`.
 * It is `configureHttpPlatform` plus what only the API has: CORS and `/docs`
 * (Scalar), the one route that relaxes Helmet's default CSP.
 */
export const configureHttpApp = async (
  app: NestFastifyApplication
): Promise<void> => {
  const env = app.get(EnvService);

  await configureHttpPlatform(app);
  app.enableCors({
    allowedHeaders: [...CORS_ALLOWED_HEADERS],
    credentials: true,
    exposedHeaders: [...CORS_EXPOSED_HEADERS],
    origin: [...env.get("CORS_ORIGINS")],
  });
  setupApiDocs(app);
};
