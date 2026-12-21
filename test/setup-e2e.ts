import "reflect-metadata";
import { afterAll, beforeAll } from "vitest";
import { loadEnvFile } from "@/shared/infra/config/load-env";
import { isolateRedisNamespace } from "@/test/support/redis";

// T3.01: test defaults first, so they win over the files below
// (`loadEnvFile` never overwrites a variable that is already set).
process.env.NODE_ENV ??= "test";
process.env.LOG_LEVEL ??= "silent";
// T3.08b: no SDK, no OTLP export; only test/tracing.e2e-spec.ts traces.
process.env.OTEL_SDK_DISABLED ??= "true";

// `.env` (local overrides, CI copies `.env.example`), then `.env.example`
// to fill whatever is missing, so a fresh clone runs without a `.env`.
loadEnvFile(".env");
loadEnvFile(".env.example");

// T3.09: a Redis key namespace per file (as in `test/setup-int.ts`), so the
// rate limit counters never leak between files or between runs. Runs before
// the file's own `beforeAll`. PostgreSQL and MongoDB per file arrive in T3.11.
let dropRedisNamespace: (() => Promise<void>) | undefined;
beforeAll(() => {
  dropRedisNamespace = isolateRedisNamespace();
});
afterAll(async () => {
  await dropRedisNamespace?.();
});
