import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyHelmetOptions } from "@fastify/helmet";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { apiReference } from "@scalar/nestjs-api-reference";
import { EnvService } from "@/shared/infra/config/env.service";
import {
  buildOpenApiDocument,
  readPackageVersion,
} from "./build-openapi-document";

export const API_DOCS_PATH = "/docs";
export const OPENAPI_JSON_PATH = "/docs/openapi.json";

/** Origin of the Scalar bundle (`@scalar/api-reference` on jsDelivr). */
const SCALAR_CDN = "https://cdn.jsdelivr.net";

/** One script nonce per response: created by the CSP header, read by the page. */
const scriptNonces = new WeakMap<ServerResponse, string>();

const scriptNonceOf = (res: ServerResponse): string => {
  let nonce = scriptNonces.get(res);
  if (nonce === undefined) {
    nonce = randomBytes(16).toString("base64");
    scriptNonces.set(res, nonce);
  }
  return nonce;
};

/**
 * CSP of `/docs` only; every other route keeps the Helmet default (T3.02).
 * Only two directives change: `script-src` (the Scalar bundle from the CDN
 * plus its inline config script, allowed by nonce, never `'unsafe-inline'`)
 * and `img-src` (logos/images in the spec). The default `style-src` already
 * allows `https:` and `'unsafe-inline'`. Helmet's `enableCSPNonces` is not used
 * because it also nonces `style-src`, which disables the `'unsafe-inline'` the
 * Scalar UI needs for its inline styles.
 */
export const API_DOCS_HELMET: Omit<FastifyHelmetOptions, "global"> = {
  contentSecurityPolicy: {
    directives: {
      imgSrc: ["'self'", "data:", "https:"],
      scriptSrc: [
        "'self'",
        SCALAR_CDN,
        (_req: IncomingMessage, res: ServerResponse) =>
          `'nonce-${scriptNonceOf(res)}'`,
      ],
    },
  },
};

/**
 * `GET /docs` (Scalar API Reference) and `GET /docs/openapi.json`, only when
 * `API_DOCS_ENABLED` (off by default in production). Disabled, both answer the
 * regular `404` Problem Details. Call it from `configureHttpApp`, before
 * `app.init()`.
 */
export const setupApiDocs = (app: NestFastifyApplication): void => {
  const env = app.get(EnvService);
  if (!env.get("API_DOCS_ENABLED")) {
    return;
  }

  const title = env.get("APP_NAME");
  const document = buildOpenApiDocument(app, {
    title,
    version: readPackageVersion(),
  });
  const fastify = app.getHttpAdapter().getInstance();

  fastify.get(OPENAPI_JSON_PATH, () => document);
  fastify.get(API_DOCS_PATH, { helmet: API_DOCS_HELMET }, (request, reply) => {
    // The Scalar handler writes the raw response itself.
    reply.hijack();
    apiReference({
      nonce: scriptNonceOf(reply.raw),
      pageTitle: title,
      url: OPENAPI_JSON_PATH,
      withFastify: true,
    })(request, reply.raw);
  });
};
