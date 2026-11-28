import helmet from "@fastify/helmet";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { EnvService } from "@/shared/infra/config/env.service";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { CORRELATION_ID_HEADER } from "@/shared/infra/http/context/correlation-id";
import { registerRequestContextHooks } from "@/shared/infra/http/context/register-request-context-hooks";
import { setupApiDocs } from "@/shared/infra/http/openapi/setup-api-docs";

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
export const CORS_EXPOSED_HEADERS = [CORRELATION_ID_HEADER] as const;

/**
 * HTTP configuration shared by `main.ts` and the e2e tests, so tests run the
 * production setup. Call it before `app.init()` / `app.listen()`.
 * Helmet keeps its default CSP; only `/docs` (Scalar) relaxes it, per route.
 * Every request runs inside a `RequestContext` (T3.05b).
 */
export const configureHttpApp = async (
  app: NestFastifyApplication
): Promise<void> => {
  const env = app.get(EnvService);

  registerRequestContextHooks(
    app.getHttpAdapter().getInstance(),
    app.get(AlsRequestContext)
  );
  await app.register(helmet);
  app.enableCors({
    allowedHeaders: [...CORS_ALLOWED_HEADERS],
    credentials: true,
    exposedHeaders: [...CORS_EXPOSED_HEADERS],
    origin: [...env.get("CORS_ORIGINS")],
  });
  setupApiDocs(app);
};
