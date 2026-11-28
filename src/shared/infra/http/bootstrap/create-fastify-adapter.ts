import { FastifyAdapter } from "@nestjs/platform-fastify";

/** Explicit request body limit (1 MiB); larger bodies get `413`. */
export const HTTP_BODY_LIMIT_BYTES = 1_048_576;

export interface FastifyAdapterEnv {
  readonly TRUST_PROXY: boolean;
}

/**
 * Fastify adapter shared by `main.ts` and the e2e tests. `logger: false`:
 * the request auto-log is replaced by the canonical log line (ADR-0013, T3.08a).
 */
export const createFastifyAdapter = (env: FastifyAdapterEnv): FastifyAdapter =>
  new FastifyAdapter({
    bodyLimit: HTTP_BODY_LIMIT_BYTES,
    logger: false,
    trustProxy: env.TRUST_PROXY,
  });
