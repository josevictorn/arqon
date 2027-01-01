import { generateKeyPairSync, KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseEnv as parseDotEnv } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeKeyPair, generateJwtEnv } from "@/test/support/jwt-keys";
import { generateMfaEncryptionKey } from "@/test/support/mfa-encryption-key";
import {
  ENV_INVALID_EVENT,
  type EnvValidationIssue,
  formatEnvInvalidLine,
  InvalidEnvError,
  loadEnv,
  loadEnvFile,
  parseEnv,
} from "./load-env";

// Vitest runs from the repository root (where vitest.config.mts lives).
const ENV_EXAMPLE_FILE = parseDotEnv(
  readFileSync(resolve(process.cwd(), ".env.example"), "utf8")
);
const MFA_ENCRYPTION_KEY = generateMfaEncryptionKey();
const JWT_ENV = generateJwtEnv();
const OTHER_JWT_ENV = generateJwtEnv();
const RSA_KEYS = encodeKeyPair(
  generateKeyPairSync("rsa", { modulusLength: 2048 })
);
/** `.env.example` with the secrets that `pnpm init:project` generates. */
const ENV_EXAMPLE: NodeJS.ProcessEnv = {
  ...ENV_EXAMPLE_FILE,
  ...JWT_ENV,
  MFA_ENCRYPTION_KEY,
};

/**
 * `APP_SLUG` of `.env.example` with an uppercase first letter (an invalid slug),
 * built at runtime so `src/` never hardcodes the project name (ADR-0012).
 */
const exampleSlug = ENV_EXAMPLE.APP_SLUG ?? "";
const CAPITALIZED_SLUG = `${exampleSlug.charAt(0).toUpperCase()}${exampleSlug.slice(1)}`;

const VALID: NodeJS.ProcessEnv = {
  ...JWT_ENV,
  APP_NAME: "Acme Cloud",
  APP_SLUG: "acme-cloud",
  APP_WEB_URL: "https://app.acme.test",
  CORS_ORIGINS: "http://localhost:5173",
  DATABASE_URL: "postgresql://user:pass@localhost:5432/acme",
  MAIL_FROM: "Acme <no-reply@acme.test>",
  MFA_ENCRYPTION_KEY,
  MONGODB_URI: "mongodb://localhost:27017/acme?replicaSet=rs0",
  NODE_ENV: "production",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
  REDIS_URL: "redis://localhost:6379",
  S3_ACCESS_KEY: "access",
  S3_BUCKET: "acme-files",
  S3_PUBLIC_URL: "https://cdn.acme.test",
  S3_REGION: "us-east-1",
  S3_SECRET_KEY: "secret",
  SMTP_HOST: "smtp.acme.test",
  SMTP_PORT: "587",
  STRIPE_SECRET_KEY: "stripe-key",
  STRIPE_WEBHOOK_SECRET: "stripe-webhook",
};

const NO_PAYMENT: NodeJS.ProcessEnv = {
  ASAAS_API_KEY: "",
  ASAAS_BASE_URL: "",
  ASAAS_WEBHOOK_TOKEN: "",
  PAYMENT_DEFAULT_PROVIDER: "",
  STRIPE_SECRET_KEY: "",
  STRIPE_WEBHOOK_SECRET: "",
};

const issuesOf = (source: NodeJS.ProcessEnv): EnvValidationIssue[] =>
  parseEnv(source).fold(
    (issues) => issues,
    () => []
  );

describe("parseEnv", () => {
  it("accepts .env.example once its secrets are generated", () => {
    const result = parseEnv(ENV_EXAMPLE);

    expect(result.isRight()).toBe(true);
    expect(result.value).toMatchObject({
      EVENT_DELIVERY_MAX_ATTEMPTS: 10,
      EVENT_HANDLER_TIMEOUT_MS: 30_000,
      EVENT_WORKER_CONCURRENCY: 4,
      EVENT_WORKER_POLL_INTERVAL_MS: 5000,
      HEALTH_CHECK_TIMEOUT_MS: 1000,
      JWT_ACCESS_EXPIRES_IN: 900,
      JWT_PREVIOUS_PUBLIC_KEYS: [],
      JWT_REFRESH_EXPIRES_IN: 604_800,
      LOG_LEVEL: "info",
      LOG_READ_SAMPLE_RATE: 1,
      LOG_SLOW_THRESHOLD_MS: 500,
      NODE_ENV: "development",
      OUTBOX_RETENTION_DAYS: 7,
      PORT: 3000,
      RATE_LIMIT_DEFAULT_LIMIT: 100,
      RATE_LIMIT_DEFAULT_TTL_MS: 60_000,
      RATE_LIMIT_ORG_DEFAULT_RPM: 600,
      RUN_WORKERS_IN_API: true,
      S3_ENDPOINT: "http://localhost:9000",
      S3_FORCE_PATH_STYLE: true,
      SMTP_HOST: "localhost",
      SMTP_PORT: 1025,
      SMTP_SECURE: false,
      WORKER_PORT: 3100,
    });
  });

  it.each([
    ["PORT", "abc"],
    ["PORT", "70000"],
    ["APP_SLUG", CAPITALIZED_SLUG],
    ["DATABASE_URL", "mysql://x"],
    ["DATABASE_LISTEN_URL", "mysql://listen"],
    ["MONGODB_URI", "postgresql://x"],
    ["REDIS_URL", "memcached://x"],
    ["REDIS_KEY_NAMESPACE", "no-trailing-colon"],
    ["REDIS_KEY_NAMESPACE", "Upper:"],
    ["LOG_READ_SAMPLE_RATE", "2"],
    ["LOG_SLOW_THRESHOLD_MS", "-5"],
    ["EVENT_DELIVERY_MAX_ATTEMPTS", "-3"],
    ["EVENT_DELIVERY_MAX_ATTEMPTS", "2.5"],
    ["EVENT_HANDLER_TIMEOUT_MS", "-7"],
    ["EVENT_WORKER_CONCURRENCY", "-2"],
    ["EVENT_WORKER_POLL_INTERVAL_MS", "0.5"],
    ["OUTBOX_RETENTION_DAYS", "-9"],
    ["OUTBOX_RETENTION_DAYS", "3.5"],
    ["HEALTH_CHECK_TIMEOUT_MS", "-1"],
    ["HEALTH_CHECK_TIMEOUT_MS", "1.5"],
    ["RATE_LIMIT_DEFAULT_LIMIT", "many"],
    ["RATE_LIMIT_DEFAULT_TTL_MS", "1.5"],
    ["RATE_LIMIT_ORG_DEFAULT_RPM", "-60"],
    ["LOG_LEVEL", "verbose"],
    ["NODE_ENV", "staging"],
    ["CORS_ORIGINS", "http://ok.test,ftp://nope.test"],
    ["OTEL_EXPORTER_OTLP_ENDPOINT", "not-a-url"],
    ["TRUST_PROXY", "maybe"],
    ["API_DOCS_ENABLED", "sometimes"],
    ["MONGO_SYNC_INDEXES_ON_BOOT", "maybe"],
    ["OTEL_SDK_DISABLED", "maybe"],
    ["MFA_ENCRYPTION_KEY", MFA_ENCRYPTION_KEY.slice(1)],
    ["MFA_ENCRYPTION_KEY", `${MFA_ENCRYPTION_KEY}0`],
    ["MFA_ENCRYPTION_KEY", `${MFA_ENCRYPTION_KEY.slice(1)}z`],
    ["JWT_KEY_ID", "with:colon"],
    ["JWT_PRIVATE_KEY", RSA_KEYS.JWT_PRIVATE_KEY],
    ["JWT_PRIVATE_KEY", JWT_ENV.JWT_PUBLIC_KEY],
    ["JWT_PUBLIC_KEY", RSA_KEYS.JWT_PUBLIC_KEY],
    ["JWT_PUBLIC_KEY", JWT_ENV.JWT_PRIVATE_KEY],
    ["JWT_PUBLIC_KEY", OTHER_JWT_ENV.JWT_PUBLIC_KEY],
    ["JWT_PREVIOUS_PUBLIC_KEYS", OTHER_JWT_ENV.JWT_PUBLIC_KEY],
    ["JWT_PREVIOUS_PUBLIC_KEYS", `old:${RSA_KEYS.JWT_PUBLIC_KEY}`],
    ["JWT_PREVIOUS_PUBLIC_KEYS", `old:${JWT_ENV.JWT_PRIVATE_KEY}`],
    ["JWT_PREVIOUS_PUBLIC_KEYS", `a:b:${OTHER_JWT_ENV.JWT_PUBLIC_KEY}`],
    [
      "JWT_PREVIOUS_PUBLIC_KEYS",
      `${JWT_ENV.JWT_KEY_ID}:${OTHER_JWT_ENV.JWT_PUBLIC_KEY}`,
    ],
    ["S3_ENDPOINT", "localhost:9000"],
    ["S3_FORCE_PATH_STYLE", "maybe"],
    ["S3_PUBLIC_URL", "ftp://cdn.acme.test"],
    ["APP_WEB_URL", "app.acme.test"],
    ["APP_WEB_URL", "ftp://app.acme.test"],
    ["SMTP_PORT", "70000"],
    ["SMTP_PORT", "smtp"],
    ["SMTP_SECURE", "maybe"],
    ["MAIL_FROM", "Acme"],
    ["MAIL_FROM", "a@acme.test, b@acme.test"],
    ["MAIL_FROM", "Acme\r\nBcc: x <a@acme.test>"],
    ["PAYMENT_DEFAULT_PROVIDER", "paypal"],
    ["ASAAS_BASE_URL", "ftp://api.asaas.test"],
    ["ASAAS_WEBHOOK_TOKEN", "a".repeat(31)],
    ["ASAAS_WEBHOOK_TOKEN", "a".repeat(256)],
    ["ASAAS_WEBHOOK_TOKEN", `${"a".repeat(32)} ${"b".repeat(32)}`],
    ["JWT_ACCESS_EXPIRES_IN", "900"],
    ["JWT_ACCESS_EXPIRES_IN", "1500ms"],
    ["JWT_REFRESH_EXPIRES_IN", "1week"],
  ])("rejects %s=%s naming the key, never the value", (key, value) => {
    const issues = issuesOf({ ...ENV_EXAMPLE, [key]: value });

    expect(issues.map((issue) => issue.key)).toEqual([key]);
    expect(JSON.stringify(issues)).not.toContain(value);
  });

  it("lists every missing required key", () => {
    const issues = issuesOf({});

    expect(issues.map((issue) => issue.key).sort()).toEqual([
      "APP_NAME",
      "APP_SLUG",
      "APP_WEB_URL",
      "CORS_ORIGINS",
      "DATABASE_URL",
      "JWT_KEY_ID",
      "JWT_PRIVATE_KEY",
      "JWT_PUBLIC_KEY",
      "MAIL_FROM",
      "MFA_ENCRYPTION_KEY",
      "MONGODB_URI",
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "REDIS_URL",
      "S3_ACCESS_KEY",
      "S3_BUCKET",
      "S3_PUBLIC_URL",
      "S3_REGION",
      "S3_SECRET_KEY",
      "SMTP_HOST",
      "SMTP_PORT",
    ]);
  });

  it.each([
    "S3_ACCESS_KEY",
    "S3_BUCKET",
    "S3_PUBLIC_URL",
    "S3_REGION",
    "S3_SECRET_KEY",
    "SMTP_HOST",
    "SMTP_PORT",
    "MAIL_FROM",
    "APP_WEB_URL",
  ])("says where to find a missing or empty %s", (key) => {
    for (const value of [undefined, ""]) {
      expect(issuesOf({ ...VALID, [key]: value })).toEqual([
        { key, message: expect.stringContaining(".env.example") },
      ]);
    }
  });

  it.each([
    ["SMTP_PASSWORD", { SMTP_USER: "acme" }],
    ["SMTP_USER", { SMTP_PASSWORD: "hunter2" }],
  ])("asks for %s when only the other one is set", (key, login) => {
    expect(issuesOf({ ...VALID, ...login })).toEqual([
      { key, message: "SMTP_USER and SMTP_PASSWORD go together" },
    ]);
  });

  it.each(["development", "test"])(
    "takes empty payment variables in %s as not configured",
    (nodeEnv) => {
      const { value } = parseEnv({
        ...VALID,
        ...NO_PAYMENT,
        NODE_ENV: nodeEnv,
      });

      expect(value).toMatchObject({
        ASAAS_API_KEY: undefined,
        ASAAS_BASE_URL: undefined,
        ASAAS_WEBHOOK_TOKEN: undefined,
        PAYMENT_DEFAULT_PROVIDER: "stripe",
        STRIPE_SECRET_KEY: undefined,
        STRIPE_WEBHOOK_SECRET: undefined,
      });
    }
  );

  it.each([
    ["stripe", ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]],
    ["asaas", ["ASAAS_API_KEY", "ASAAS_BASE_URL", "ASAAS_WEBHOOK_TOKEN"]],
  ])(
    "asks in production only for the variables of the default provider %s",
    (provider, keys) => {
      const issues = issuesOf({
        ...VALID,
        ...NO_PAYMENT,
        PAYMENT_DEFAULT_PROVIDER: provider,
      });

      expect(issues).toEqual(
        keys.map((key) => ({
          key,
          message: expect.stringContaining("PAYMENT_DEFAULT_PROVIDER"),
        }))
      );
    }
  );

  it.each([32, 255])(
    "takes an ASAAS_WEBHOOK_TOKEN of %i characters",
    (size) => {
      const ASAAS_WEBHOOK_TOKEN = "a".repeat(size);

      expect(parseEnv({ ...VALID, ASAAS_WEBHOOK_TOKEN }).value).toMatchObject({
        ASAAS_WEBHOOK_TOKEN,
      });
    }
  );

  it("drops the final slash of ASAAS_BASE_URL", () => {
    const { value } = parseEnv({
      ...VALID,
      ASAAS_BASE_URL: "https://api.asaas.test/v3/",
    });

    expect(value).toMatchObject({
      ASAAS_BASE_URL: "https://api.asaas.test/v3",
    });
  });

  it("keeps the sub-path of APP_WEB_URL and drops the final slash", () => {
    const { value } = parseEnv({
      ...VALID,
      APP_WEB_URL: "https://acme.test/app/",
    });

    expect(value).toMatchObject({ APP_WEB_URL: "https://acme.test/app" });
  });

  it("takes the SMTP login and a sender without a name", () => {
    const smtp = {
      MAIL_FROM: "no-reply@acme.test",
      SMTP_PASSWORD: "hunter2",
      SMTP_USER: "acme",
    };

    expect(parseEnv({ ...VALID, ...smtp }).value).toMatchObject(smtp);
  });

  it("defaults to AWS S3 and drops the final slash of the public URL", () => {
    const { value } = parseEnv({
      ...VALID,
      S3_PUBLIC_URL: "https://cdn.acme.test/files/",
    });

    expect(value).toMatchObject({
      S3_FORCE_PATH_STYLE: false,
      S3_PUBLIC_URL: "https://cdn.acme.test/files",
    });
    expect(value).not.toHaveProperty("S3_ENDPOINT");
  });

  it.each([
    ["missing", undefined],
    ["empty, as in .env.example", ENV_EXAMPLE_FILE.MFA_ENCRYPTION_KEY],
  ])("says how to generate a %s MFA_ENCRYPTION_KEY", (_, value) => {
    expect(issuesOf({ ...VALID, MFA_ENCRYPTION_KEY: value })).toEqual([
      {
        key: "MFA_ENCRYPTION_KEY",
        message: expect.stringContaining("command in .env.example"),
      },
    ]);
  });

  it.each(["JWT_KEY_ID", "JWT_PRIVATE_KEY", "JWT_PUBLIC_KEY"])(
    "says how to generate a missing or empty %s",
    (key) => {
      for (const value of [undefined, ENV_EXAMPLE_FILE[key]]) {
        expect(issuesOf({ ...VALID, [key]: value })).toEqual([
          {
            key,
            message: expect.stringContaining("command in .env.example"),
          },
        ]);
      }
    }
  );

  it("reads the previous public keys with their ids", () => {
    const result = parseEnv({
      ...VALID,
      JWT_PREVIOUS_PUBLIC_KEYS: `${OTHER_JWT_ENV.JWT_KEY_ID}:${OTHER_JWT_ENV.JWT_PUBLIC_KEY}, old:${JWT_ENV.JWT_PUBLIC_KEY}`,
    });

    expect(result.isRight() && result.value.JWT_PREVIOUS_PUBLIC_KEYS).toEqual([
      { keyId: OTHER_JWT_ENV.JWT_KEY_ID, publicKey: expect.any(KeyObject) },
      { keyId: "old", publicKey: expect.any(KeyObject) },
    ]);
  });

  it("splits and trims CORS_ORIGINS", () => {
    const result = parseEnv({
      ...VALID,
      CORS_ORIGINS: "http://a.test, http://b.test,",
    });

    expect(result.isRight() && result.value.CORS_ORIGINS).toEqual([
      "http://a.test",
      "http://b.test",
    ]);
  });

  it("applies defaults and derives OTEL_SERVICE_NAME from APP_SLUG", () => {
    const result = parseEnv(VALID);

    expect(result.value).toEqual({
      API_DOCS_ENABLED: false,
      APP_NAME: "Acme Cloud",
      APP_SLUG: "acme-cloud",
      APP_WEB_URL: "https://app.acme.test",
      CORS_ORIGINS: ["http://localhost:5173"],
      DATABASE_LISTEN_URL: "postgresql://user:pass@localhost:5432/acme",
      DATABASE_URL: "postgresql://user:pass@localhost:5432/acme",
      EVENT_DELIVERY_MAX_ATTEMPTS: 10,
      EVENT_HANDLER_TIMEOUT_MS: 30_000,
      EVENT_WORKER_CONCURRENCY: 4,
      EVENT_WORKER_POLL_INTERVAL_MS: 5000,
      HEALTH_CHECK_TIMEOUT_MS: 1000,
      JWT_ACCESS_EXPIRES_IN: 900,
      JWT_KEY_ID: JWT_ENV.JWT_KEY_ID,
      JWT_PREVIOUS_PUBLIC_KEYS: [],
      JWT_PRIVATE_KEY: expect.any(KeyObject),
      JWT_PUBLIC_KEY: expect.any(KeyObject),
      JWT_REFRESH_EXPIRES_IN: 604_800,
      LOG_LEVEL: "info",
      LOG_READ_SAMPLE_RATE: 1,
      LOG_SLOW_THRESHOLD_MS: 500,
      MAIL_FROM: "Acme <no-reply@acme.test>",
      MFA_ENCRYPTION_KEY,
      MONGO_SYNC_INDEXES_ON_BOOT: true,
      MONGODB_URI: "mongodb://localhost:27017/acme?replicaSet=rs0",
      NODE_ENV: "production",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
      OTEL_LOGS_EXPORTER: "none",
      OTEL_SDK_DISABLED: false,
      OTEL_SERVICE_NAME: "acme-cloud-api",
      OUTBOX_RETENTION_DAYS: 7,
      PAYMENT_DEFAULT_PROVIDER: "stripe",
      PORT: 3000,
      PROCESS_ROLE: "api",
      RATE_LIMIT_DEFAULT_LIMIT: 100,
      RATE_LIMIT_DEFAULT_TTL_MS: 60_000,
      RATE_LIMIT_ORG_DEFAULT_RPM: 600,
      REDIS_KEY_NAMESPACE: "",
      REDIS_URL: "redis://localhost:6379",
      RUN_WORKERS_IN_API: false,
      S3_ACCESS_KEY: "access",
      S3_BUCKET: "acme-files",
      S3_FORCE_PATH_STYLE: false,
      S3_PUBLIC_URL: "https://cdn.acme.test",
      S3_REGION: "us-east-1",
      S3_SECRET_KEY: "secret",
      SMTP_HOST: "smtp.acme.test",
      SMTP_PORT: 587,
      SMTP_SECURE: false,
      STRIPE_SECRET_KEY: "stripe-key",
      STRIPE_WEBHOOK_SECRET: "stripe-webhook",
      TRUST_PROXY: false,
      WORKER_PORT: 3100,
    });
  });

  it("keeps an explicit DATABASE_LISTEN_URL apart from DATABASE_URL", () => {
    const direct = "postgresql://user:pass@direct:5432/acme";
    const result = parseEnv({ ...VALID, DATABASE_LISTEN_URL: direct });

    expect(result.value).toMatchObject({
      DATABASE_LISTEN_URL: direct,
      DATABASE_URL: VALID.DATABASE_URL,
    });
  });

  it("names the service after PROCESS_ROLE unless OTEL_SERVICE_NAME is set", () => {
    const worker = parseEnv({ ...VALID, PROCESS_ROLE: "worker" });
    const named = parseEnv({
      ...VALID,
      OTEL_SERVICE_NAME: "custom",
      PROCESS_ROLE: "worker",
    });

    expect(worker.value).toMatchObject({
      OTEL_SERVICE_NAME: "acme-cloud-worker",
    });
    expect(named.value).toMatchObject({ OTEL_SERVICE_NAME: "custom" });
  });

  it.each([
    ["PROCESS_ROLE", "cron"],
    ["RUN_WORKERS_IN_API", "maybe"],
    ["WORKER_PORT", "70000"],
  ])("rejects %s=%s", (key, value) => {
    expect(issuesOf({ ...VALID, [key]: value })).toMatchObject([{ key }]);
  });

  it.each([
    ["true", true],
    ["false", false],
  ])("parses RUN_WORKERS_IN_API=%s as a boolean", (raw, expected) => {
    const result = parseEnv({ ...VALID, RUN_WORKERS_IN_API: raw });

    expect(result.isRight() && result.value.RUN_WORKERS_IN_API).toBe(expected);
  });

  it.each(["staging:", "test:3:0f9c1d2e:"])(
    "accepts REDIS_KEY_NAMESPACE=%s",
    (namespace) => {
      const result = parseEnv({ ...VALID, REDIS_KEY_NAMESPACE: namespace });

      expect(result.isRight() && result.value.REDIS_KEY_NAMESPACE).toBe(
        namespace
      );
    }
  );

  it.each([
    ["true", true],
    ["false", false],
  ])("parses TRUST_PROXY=%s as a boolean", (raw, expected) => {
    const result = parseEnv({ ...VALID, TRUST_PROXY: raw });

    expect(result.isRight() && result.value.TRUST_PROXY).toBe(expected);
  });

  it.each([
    ["true", true],
    ["false", false],
  ])("parses MONGO_SYNC_INDEXES_ON_BOOT=%s as a boolean", (raw, expected) => {
    const result = parseEnv({ ...VALID, MONGO_SYNC_INDEXES_ON_BOOT: raw });

    expect(result.isRight() && result.value.MONGO_SYNC_INDEXES_ON_BOOT).toBe(
      expected
    );
  });

  it.each([
    ["true", true],
    ["false", false],
  ])("parses OTEL_SDK_DISABLED=%s as a boolean", (raw, expected) => {
    const result = parseEnv({ ...VALID, OTEL_SDK_DISABLED: raw });

    expect(result.isRight() && result.value.OTEL_SDK_DISABLED).toBe(expected);
  });

  it.each([
    ["development", "debug"],
    ["test", "silent"],
    ["production", "info"],
  ])("defaults LOG_LEVEL by NODE_ENV=%s to %s (ADR-0013)", (nodeEnv, level) => {
    const result = parseEnv({ ...VALID, NODE_ENV: nodeEnv });

    expect(result.isRight() && result.value.LOG_LEVEL).toBe(level);
  });

  it.each([
    ["development", "otlp"],
    ["test", "none"],
    ["production", "none"],
  ])(
    "defaults OTEL_LOGS_EXPORTER by NODE_ENV=%s to %s (ADR-0034)",
    (nodeEnv, exporter) => {
      const result = parseEnv({ ...VALID, NODE_ENV: nodeEnv });

      expect(result.isRight() && result.value.OTEL_LOGS_EXPORTER).toBe(
        exporter
      );
    }
  );

  it.each([
    ["otlp", "production"],
    ["none", "development"],
  ])(
    "parses OTEL_LOGS_EXPORTER=%s over the NODE_ENV=%s default",
    (exporter, nodeEnv) => {
      const result = parseEnv({
        ...VALID,
        NODE_ENV: nodeEnv,
        OTEL_LOGS_EXPORTER: exporter,
      });

      expect(result.isRight() && result.value.OTEL_LOGS_EXPORTER).toBe(
        exporter
      );
    }
  );

  it("rejects an OTEL_LOGS_EXPORTER the app does not support", () => {
    expect(issuesOf({ ...VALID, OTEL_LOGS_EXPORTER: "console" })).toEqual([
      expect.objectContaining({ key: "OTEL_LOGS_EXPORTER" }),
    ]);
  });

  it.each([
    ["development", true],
    ["test", true],
    ["production", false],
  ])("defaults API_DOCS_ENABLED by NODE_ENV=%s to %s", (nodeEnv, enabled) => {
    const result = parseEnv({ ...VALID, NODE_ENV: nodeEnv });

    expect(result.isRight() && result.value.API_DOCS_ENABLED).toBe(enabled);
  });

  it.each([
    ["true", "production", true],
    ["false", "development", false],
  ])(
    "parses API_DOCS_ENABLED=%s over the NODE_ENV=%s default",
    (raw, nodeEnv, enabled) => {
      const result = parseEnv({
        ...VALID,
        API_DOCS_ENABLED: raw,
        NODE_ENV: nodeEnv,
      });

      expect(result.isRight() && result.value.API_DOCS_ENABLED).toBe(enabled);
    }
  );

  it("defaults NODE_ENV to development", () => {
    const result = parseEnv({ ...VALID, NODE_ENV: undefined });

    expect(result.isRight() && result.value.NODE_ENV).toBe("development");
  });

  it("accepts the alternative URI schemes", () => {
    const result = parseEnv({
      ...VALID,
      DATABASE_URL: "postgres://user:pass@db.internal:5432/acme",
      MONGODB_URI: "mongodb+srv://user:pass@cluster0.example.net/acme",
      REDIS_URL: "rediss://cache.internal:6380",
    });

    expect(result.isRight()).toBe(true);
  });

  it("accepts a multi-host MongoDB replica set URI", () => {
    const result = parseEnv({
      ...VALID,
      MONGODB_URI: "mongodb://h1:27017,h2:27017/acme?replicaSet=rs0",
    });

    expect(result.isRight()).toBe(true);
  });

  it("reports a non-object source under (root)", () => {
    const issues = issuesOf(null as unknown as NodeJS.ProcessEnv);

    expect(issues.map((issue) => issue.key)).toEqual(["(root)"]);
  });

  it("drops variables outside the schema", () => {
    const result = parseEnv({ ...VALID, UNRELATED_SECRET: "s3cr3t" });

    expect(result.value).not.toHaveProperty("UNRELATED_SECRET");
  });
});

describe("loadEnvFile / loadEnv", () => {
  const dirs: string[] = [];
  const KEYS = ["T301_FROM_FILE", "T301_FROM_ENV"];

  const writeEnvFile = (content: string): string => {
    const dir = mkdtempSync(join(tmpdir(), "load-env-"));
    dirs.push(dir);
    const path = join(dir, ".env");
    writeFileSync(path, content);
    return path;
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const key of KEYS) {
      delete process.env[key];
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("loads the file without overwriting the environment", () => {
    vi.stubEnv("T301_FROM_ENV", "environment");
    const path = writeEnvFile("T301_FROM_FILE=file\nT301_FROM_ENV=file\n");

    expect(loadEnvFile(path)).toBe(true);
    expect(process.env.T301_FROM_FILE).toBe("file");
    expect(process.env.T301_FROM_ENV).toBe("environment");
  });

  it("ignores a missing file", () => {
    expect(loadEnvFile(join(tmpdir(), "missing-dir-t301", ".env"))).toBe(false);
  });

  it("validates process.env after loading the file", () => {
    for (const [key, value] of Object.entries(VALID)) {
      vi.stubEnv(key, value);
    }
    const path = writeEnvFile("T301_FROM_FILE=file\n");

    const result = loadEnv(path);

    expect(result.isRight() && result.value.APP_SLUG).toBe("acme-cloud");
    expect(process.env.T301_FROM_FILE).toBe("file");
  });
});

describe("formatEnvInvalidLine", () => {
  it("writes one fatal JSON line with the issues", () => {
    const issues = [{ key: "PORT", message: "Invalid input" }];

    const line = formatEnvInvalidLine(issues);

    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toEqual({
      event: ENV_INVALID_EVENT,
      issues,
      level: "fatal",
    });
  });
});

describe("InvalidEnvError", () => {
  it("names each invalid key once, without values", () => {
    const error = new InvalidEnvError([
      { key: "PORT", message: "Too small" },
      { key: "PORT", message: "Not an integer" },
      { key: "REDIS_URL", message: "Invalid URL" },
    ]);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("InvalidEnvError");
    expect(error.message).toBe(
      "Invalid environment variables: PORT, REDIS_URL"
    );
    expect(error.issues).toHaveLength(3);
  });
});
