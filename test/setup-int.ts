import "reflect-metadata";
import { afterAll, beforeAll } from "vitest";
import { loadEnvFile } from "@/shared/infra/config/load-env";
import { isolateMongoDatabase } from "@/test/support/mongo";
import { isolatePostgresSchema } from "@/test/support/postgres";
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

// T3.05a: every test file gets its own migrated PostgreSQL schema, and
// `DATABASE_URL` (runtime role) points at it. Runs before the file's own
// `beforeAll` and is dropped after its `afterAll` (hooks run as a stack), so
// read `DATABASE_URL` inside hooks, never at module top level.
// T3.06: same for MongoDB, a database `test_<worker>_<uuid>` per file
// (`MONGODB_URI`), dropped at the end.
// T3.07: same for Redis, a key namespace `test:<worker>:<uuid>:` per file
// (`REDIS_KEY_NAMESPACE`), cleaned by `SCAN` + `UNLINK` at the end.
let dropPostgresSchema: (() => Promise<void>) | undefined;
let dropMongoDatabase: (() => Promise<void>) | undefined;
let dropRedisNamespace: (() => Promise<void>) | undefined;
beforeAll(async () => {
  dropMongoDatabase = isolateMongoDatabase();
  dropRedisNamespace = isolateRedisNamespace();
  dropPostgresSchema = await isolatePostgresSchema();
}, 60_000);
afterAll(async () => {
  await Promise.all([
    dropPostgresSchema?.(),
    dropMongoDatabase?.(),
    dropRedisNamespace?.(),
  ]);
});
