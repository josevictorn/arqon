import "reflect-metadata";
import { loadEnvFile } from "@/shared/infra/config/load-env";
import { seedFakerPerTest } from "@/test/support/faker-seed";
import { isolateTestFile } from "@/test/support/isolate-test-file";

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

// T3.05a, T3.06, T3.07: a PostgreSQL schema, a MongoDB database and a Redis
// namespace per file (`test/support/isolate-test-file.ts`).
isolateTestFile();

// T3.11: `@faker-js/faker` seeded from the test name (deterministic data).
seedFakerPerTest();
