import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  insertDelivery,
  insertOutboxEvent,
  ownerQuery,
} from "./support/outbox-rows";

// Vitest runs from the repository root (where vitest.config.mts lives).
const ROOT = process.cwd();
const SWC = resolve(ROOT, "node_modules/.bin/swc");
const TIMEOUT_MS = 60_000;
const CONSUMER = "testing.gone";

let buildDir = "";

beforeAll(() => {
  buildDir = mkdtempSync(join(tmpdir(), "events-redrive-"));
  execFileSync(
    SWC,
    [
      "src",
      "--out-dir",
      buildDir,
      "--config-file",
      ".swcrc",
      "--strip-leading-paths",
      // The i18n dictionaries (`assets` in nest-cli.json).
      "--copy-files",
      "--ignore",
      "**/*.spec.ts,**/*.int-spec.ts",
    ],
    { cwd: ROOT, stdio: "pipe" }
  );
}, TIMEOUT_MS);

afterAll(() => {
  rmSync(buildDir, { force: true, recursive: true });
});

interface Result {
  readonly code: number | string | null | undefined;
  readonly stderr: string;
  readonly stdout: string;
}

/** Runs the command like `pnpm events:redrive`, on the stores of this file. */
const run = (...args: string[]): Promise<Result> =>
  new Promise((done) => {
    execFile(
      process.execPath,
      ["cli/events-redrive.js", ...args],
      {
        cwd: buildDir,
        env: {
          APP_NAME: "Acme Cloud",
          APP_SLUG: "acme-cloud",
          APP_WEB_URL: process.env.APP_WEB_URL,
          CORS_ORIGINS: "http://localhost:5173",
          DATABASE_URL: process.env.DATABASE_URL,
          JWT_KEY_ID: process.env.JWT_KEY_ID,
          JWT_PRIVATE_KEY: process.env.JWT_PRIVATE_KEY,
          JWT_PUBLIC_KEY: process.env.JWT_PUBLIC_KEY,
          MAIL_FROM: process.env.MAIL_FROM,
          MFA_ENCRYPTION_KEY: process.env.MFA_ENCRYPTION_KEY,
          MONGODB_URI: process.env.MONGODB_URI,
          NODE_ENV: "test",
          NODE_PATH: resolve(ROOT, "node_modules"),
          OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
          REDIS_KEY_NAMESPACE: process.env.REDIS_KEY_NAMESPACE,
          REDIS_URL: process.env.REDIS_URL,
          S3_ACCESS_KEY: process.env.S3_ACCESS_KEY,
          S3_BUCKET: process.env.S3_BUCKET,
          S3_PUBLIC_URL: process.env.S3_PUBLIC_URL,
          S3_REGION: process.env.S3_REGION,
          S3_SECRET_KEY: process.env.S3_SECRET_KEY,
          SMTP_HOST: process.env.SMTP_HOST,
          SMTP_PORT: process.env.SMTP_PORT,
        },
        timeout: TIMEOUT_MS / 2,
      },
      (error, stdout, stderr) =>
        done({ code: error ? error.code : 0, stderr, stdout })
    );
  });

const statusOf = async (id: string): Promise<string | undefined> => {
  const [row] = await ownerQuery<{ status: string }>(
    "SELECT status::text AS status FROM event_deliveries WHERE id = $1",
    [id]
  );
  return row?.status;
};

describe("pnpm events:redrive (T4.12b)", () => {
  let first: string;
  let second: string;

  beforeEach(async () => {
    await ownerQuery("TRUNCATE outbox_events, event_deliveries");
    first = await insertDelivery(await insertOutboxEvent(), CONSUMER);
    second = await insertDelivery(await insertOutboxEvent(), CONSUMER);
  });

  it(
    "--id sends that delivery back to PENDING, once",
    async () => {
      expect(await run("--id", first)).toEqual({
        code: 0,
        stderr: "",
        stdout: "1 FAILED deliveries sent back to PENDING.\n",
      });
      expect(await statusOf(first)).toBe("PENDING");
      expect(await statusOf(second)).toBe("FAILED");

      const again = await run("--id", first);
      expect(again.code).toBe(1);
      expect(again.stderr).toContain(`No FAILED delivery with id ${first}`);
    },
    TIMEOUT_MS
  );

  it(
    "--consumer warns when the code has no such consumer",
    async () => {
      const result = await run("--consumer", CONSUMER);

      expect(result.code).toBe(0);
      expect(result.stdout).toContain("2 FAILED deliveries");
      expect(result.stderr).toContain(`no consumer "${CONSUMER}"`);
    },
    TIMEOUT_MS
  );

  it(
    "--all only counts; --all --yes redrives",
    async () => {
      const preview = await run("--all");
      expect(preview.code).toBe(0);
      expect(preview.stdout).toContain("2 FAILED deliveries. Nothing changed");
      expect(await statusOf(first)).toBe("FAILED");

      const confirmed = await run("--all", "--yes");
      expect(confirmed.code).toBe(0);
      expect(await statusOf(first)).toBe("PENDING");
      expect(await statusOf(second)).toBe("PENDING");
    },
    TIMEOUT_MS
  );
});
