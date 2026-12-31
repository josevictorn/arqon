import "reflect-metadata";
import { loadEnvFile } from "@/shared/infra/config/load-env";
import { seedFakerPerTest } from "@/test/support/faker-seed";
import { isolateTestFile } from "@/test/support/isolate-test-file";
import { generateJwtEnv } from "@/test/support/jwt-keys";
import { generateMfaEncryptionKey } from "@/test/support/mfa-encryption-key";

// T3.01: test defaults first, so they win over the files below
// (`loadEnvFile` never overwrites a variable that is already set).
process.env.NODE_ENV ??= "test";
process.env.LOG_LEVEL ??= "silent";
// T3.08b: no SDK, no OTLP export; only test/tracing.e2e-spec.ts traces.
process.env.OTEL_SDK_DISABLED ??= "true";
// T4.03a: `.env.example` turns it on; a test that wants the workers stubs it.
process.env.RUN_WORKERS_IN_API ??= "false";
// T5.01a: `.env.example` leaves it empty; one key per run, never a fixed one.
process.env.MFA_ENCRYPTION_KEY ||= generateMfaEncryptionKey();
// T5.01b: same for the JWT key pair, whose three variables go together.
if (!process.env.JWT_PRIVATE_KEY) {
  Object.assign(process.env, generateJwtEnv());
}

// `.env` (local overrides, CI copies `.env.example`), then `.env.example`
// to fill whatever is missing, so a fresh clone runs without a `.env`.
loadEnvFile(".env");
loadEnvFile(".env.example");

// T3.11: same isolation as `int`, per file: a migrated PostgreSQL schema, a
// MongoDB database and a Redis namespace (T3.09 had only Redis). Boot the
// app inside `beforeAll` (`createTestApp`), never at module top level.
isolateTestFile();

seedFakerPerTest();
