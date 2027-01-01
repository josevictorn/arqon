import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateJwtEnv } from "@/test/support/jwt-keys";
import { generateMfaEncryptionKey } from "@/test/support/mfa-encryption-key";

// Vitest runs from the repository root (where vitest.config.mts lives).
const ROOT = process.cwd();
const SWC = resolve(ROOT, "node_modules/.bin/swc");

const VALID_ENV = {
  ...generateJwtEnv(),
  APP_NAME: "Acme Cloud",
  APP_SLUG: "acme-cloud",
  APP_WEB_URL: "https://app.acme.test",
  CORS_ORIGINS: "http://localhost:5173",
  DATABASE_URL: "postgresql://user:pass@localhost:5432/acme",
  MAIL_FROM: "Acme <no-reply@acme.test>",
  MFA_ENCRYPTION_KEY: generateMfaEncryptionKey(),
  MONGODB_URI: "mongodb://localhost:27017/acme",
  NODE_ENV: "test",
  // Nothing listens here: the SDK never gets to export (no span is created).
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9",
  REDIS_URL: "redis://localhost:6379",
  S3_ACCESS_KEY: "access",
  S3_BUCKET: "acme-files",
  S3_PUBLIC_URL: "https://cdn.acme.test",
  S3_REGION: "us-east-1",
  S3_SECRET_KEY: "secret",
  SMTP_HOST: "smtp.acme.test",
  SMTP_PORT: "587",
};

/** The libraries whose instrumentation needs them loaded after the SDK. */
const INSTRUMENTED_PACKAGES = [
  "@nestjs/core",
  "@prisma/client",
  "fastify",
  "ioredis",
  "mongodb",
  "pino",
] as const;

/**
 * Runs after `--require ./instrumentation.js`, like `pnpm start`: lists the
 * instrumented packages the preload already loaded, then loads `ioredis` and
 * Nest's `NestFactory` and reports whether they came out patched.
 */
const PROBE = `
const packages = ${JSON.stringify(INSTRUMENTED_PACKAGES)};
const loadedEarly = packages.filter((name) =>
  Object.keys(require.cache).some((file) =>
    file.includes("/node_modules/" + name + "/")
  )
);
require("reflect-metadata");
const { Redis } = require("ioredis");
const { NestFactoryStatic } = require("@nestjs/core/nest-factory");
process.stdout.write(JSON.stringify({
  loadedEarly,
  nestPatched: "__wrapped" in NestFactoryStatic.prototype.create,
  redisPatched: "__wrapped" in Redis.prototype.sendCommand,
}));
`;

interface ProbeResult {
  readonly loadedEarly: string[];
  readonly nestPatched: boolean;
  readonly redisPatched: boolean;
}

let buildDir = "";

const probe = (env: Record<string, string>): ProbeResult => {
  const result = spawnSync(
    process.execPath,
    ["--require", "./instrumentation.js", "--eval", PROBE],
    {
      cwd: buildDir,
      encoding: "utf8",
      env: { ...env, NODE_PATH: resolve(ROOT, "node_modules") },
      timeout: 20_000,
    }
  );
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout) as ProbeResult;
};

beforeAll(() => {
  buildDir = mkdtempSync(join(tmpdir(), "instrumentation-preload-"));
  execFileSync(
    SWC,
    [
      "src",
      "--out-dir",
      buildDir,
      "--config-file",
      ".swcrc",
      "--strip-leading-paths",
      "--ignore",
      "**/*.spec.ts,**/*.int-spec.ts",
    ],
    { cwd: ROOT, stdio: "pipe" }
  );
});

afterAll(() => {
  rmSync(buildDir, { force: true, recursive: true });
});

describe("node --require ./instrumentation.js (T3.08b)", () => {
  it("loads no instrumented library before the SDK, which then patches them", () => {
    expect(probe({ ...VALID_ENV, OTEL_SDK_DISABLED: "false" })).toEqual({
      loadedEarly: [],
      nestPatched: true,
      redisPatched: true,
    });
  });

  it("keeps the preload clean for the worker process too (T4.03a)", () => {
    expect(
      probe({
        ...VALID_ENV,
        OTEL_SDK_DISABLED: "false",
        PROCESS_ROLE: "worker",
      })
    ).toEqual({ loadedEarly: [], nestPatched: true, redisPatched: true });
  });

  it("patches nothing with OTEL_SDK_DISABLED=true", () => {
    expect(probe({ ...VALID_ENV, OTEL_SDK_DISABLED: "true" })).toMatchObject({
      nestPatched: false,
      redisPatched: false,
    });
  });

  it("starts no SDK and stays quiet when the env is invalid (main reports it)", () => {
    expect(
      probe({ ...VALID_ENV, DATABASE_URL: "nope", OTEL_SDK_DISABLED: "false" })
    ).toMatchObject({ nestPatched: false, redisPatched: false });
  });
});
