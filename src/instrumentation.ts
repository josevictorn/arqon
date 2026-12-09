/**
 * OpenTelemetry bootstrap (T3.08b, ADR-0006), preloaded before `main`:
 * `node --require ./dist/instrumentation.js dist/main.js` (`pnpm start`,
 * and `pnpm dev` through `nest start --exec`).
 *
 * The instrumentations patch `@nestjs/core`, `fastify`, `mongodb` and
 * `ioredis` when they are first required, so this file runs before any of
 * them is loaded: import nothing here that loads them, directly or not
 * (`test/scripts/instrumentation-preload.spec.ts` guards it).
 *
 * It runs before the `EnvModule` exists, so it validates the env itself with
 * the same loader as `main` (`.env` + Zod schema). An invalid env starts no
 * SDK: `main` then reports it and exits.
 */
import { loadEnv } from "@/shared/infra/config/load-env";
import { startTracing } from "@/shared/infra/observability/tracing/start-tracing";

const env = loadEnv();
if (env.isRight()) {
  startTracing(env.value);
}
