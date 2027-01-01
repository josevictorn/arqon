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

const SECRET = "mysql://admin:t301-s3cr3t@db.internal/acme";

const OTHER_KEYS = generateJwtEnv();
const SHORT_KEY = generateMfaEncryptionKey().slice(2);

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
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
  REDIS_URL: "redis://localhost:6379",
  S3_ACCESS_KEY: "access",
  S3_BUCKET: "acme-files",
  S3_PUBLIC_URL: "https://cdn.acme.test",
  S3_REGION: "us-east-1",
  S3_SECRET_KEY: "secret",
  SMTP_HOST: "smtp.acme.test",
  SMTP_PORT: "587",
};

let buildDir = "";

beforeAll(() => {
  buildDir = mkdtempSync(join(tmpdir(), "bootstrap-env-"));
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

describe("bootstrap with an invalid env", () => {
  it("exits with code 1 and a fatal line naming only the key", () => {
    const result = spawnSync(process.execPath, ["main.js"], {
      cwd: buildDir,
      encoding: "utf8",
      env: {
        ...VALID_ENV,
        DATABASE_URL: SECRET,
        NODE_PATH: resolve(ROOT, "node_modules"),
      },
      timeout: 10_000,
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("app.bootstrap.env_invalid");
    expect(result.stderr).toContain("DATABASE_URL");
    expect(result.stderr).not.toContain(SECRET);
    expect(result.stderr).not.toContain("t301-s3cr3t");
    expect(JSON.parse(result.stderr)).toMatchObject({
      event: "app.bootstrap.env_invalid",
      issues: [{ key: "DATABASE_URL" }],
      level: "fatal",
    });
  });

  it.each([
    ["missing", {}],
    ["too short", { MFA_ENCRYPTION_KEY: SHORT_KEY }],
  ])("does not start with a %s MFA_ENCRYPTION_KEY", (_, override) => {
    const { MFA_ENCRYPTION_KEY: _key, ...withoutKey } = VALID_ENV;
    const result = spawnSync(process.execPath, ["main.js"], {
      cwd: buildDir,
      encoding: "utf8",
      env: {
        ...withoutKey,
        ...override,
        NODE_PATH: resolve(ROOT, "node_modules"),
      },
      timeout: 10_000,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain(SHORT_KEY);
    expect(JSON.parse(result.stderr)).toMatchObject({
      event: "app.bootstrap.env_invalid",
      issues: [{ key: "MFA_ENCRYPTION_KEY" }],
    });
  });

  it.each([
    ["a key that is not Ed25519", "JWT_PRIVATE_KEY", SHORT_KEY],
    ["a mismatched pair", "JWT_PUBLIC_KEY", OTHER_KEYS.JWT_PUBLIC_KEY],
  ])("does not start with %s", (_, key, value) => {
    const result = spawnSync(process.execPath, ["main.js"], {
      cwd: buildDir,
      encoding: "utf8",
      env: {
        ...VALID_ENV,
        [key]: value,
        NODE_PATH: resolve(ROOT, "node_modules"),
      },
      timeout: 10_000,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain(value);
    expect(result.stderr).not.toContain(VALID_ENV.JWT_PRIVATE_KEY);
    expect(JSON.parse(result.stderr)).toMatchObject({
      event: "app.bootstrap.env_invalid",
      issues: [{ key }],
    });
  });
});
