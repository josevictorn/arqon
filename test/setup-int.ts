import "reflect-metadata";
import { afterAll, beforeAll } from "vitest";
import { loadEnvFile } from "@/shared/infra/config/load-env";
import { isolatePostgresSchema } from "@/test/support/postgres";

// T3.01: test defaults first, so they win over the files below
// (`loadEnvFile` never overwrites a variable that is already set).
process.env.NODE_ENV ??= "test";
process.env.LOG_LEVEL ??= "silent";

// `.env` (local overrides, CI copies `.env.example`), then `.env.example`
// to fill whatever is missing, so a fresh clone runs without a `.env`.
loadEnvFile(".env");
loadEnvFile(".env.example");

// T3.05a: every test file gets its own migrated PostgreSQL schema, and
// `DATABASE_URL` (runtime role) points at it. Runs before the file's own
// `beforeAll` and is dropped after its `afterAll` (hooks run as a stack), so
// read `DATABASE_URL` inside hooks, never at module top level.
// Mongo/Redis isolation: T3.06/T3.07.
let dropPostgresSchema: (() => Promise<void>) | undefined;
beforeAll(async () => {
  dropPostgresSchema = await isolatePostgresSchema();
}, 60_000);
afterAll(async () => {
  await dropPostgresSchema?.();
});
