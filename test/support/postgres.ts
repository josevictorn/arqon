import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import pg from "pg";

/**
 * Per-file PostgreSQL isolation for `int` and `e2e` tests (T3.05a, T3.11).
 *
 * Each test file gets its own schema `test_<worker>_<uuid>`: created and
 * migrated (`prisma migrate deploy`) as the owner (`DATABASE_MIGRATION_URL`),
 * used by the code under test as the runtime role (`DATABASE_URL`, ADR-0031)
 * and dropped at the end of the file.
 */

const execFileAsync = promisify(execFile);
const PRISMA_CLI = resolve(process.cwd(), "node_modules/prisma/build/index.js");

export interface TestSchema {
  /** Runtime-role URL pointing at the schema (`?schema=`). */
  readonly databaseUrl: string;
  /** Owner URL pointing at the schema (migrations, fixtures that bypass RLS). */
  readonly migrationUrl: string;
  /** Schema name, e.g. `test_3_0f9c…`. */
  readonly name: string;
}

const requiredEnv = (key: "DATABASE_URL" | "DATABASE_MIGRATION_URL") => {
  const value = process.env[key];
  if (!value) {
    throw new Error(`${key} is required by the integration tests.`);
  }
  return value;
};

const withSchema = (databaseUrl: string, schema: string) => {
  const url = new URL(databaseUrl);
  url.searchParams.set("schema", schema);
  return url.toString();
};

const withoutSchema = (databaseUrl: string) => {
  const url = new URL(databaseUrl);
  url.searchParams.delete("schema");
  return url.toString();
};

const quoteIdentifier = (identifier: string) =>
  `"${identifier.replaceAll('"', '""')}"`;

/** Runs `fn` with a client connected as the schema owner. */
export const withOwnerClient = async <T>(
  migrationUrl: string,
  fn: (client: pg.Client) => Promise<T>
): Promise<T> => {
  const url = new URL(migrationUrl);
  const schema = url.searchParams.get("schema");
  url.searchParams.delete("schema");
  const client = new pg.Client({
    connectionString: url.toString(),
    ...(schema ? { options: `-c search_path=${schema}` } : {}),
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
};

export const dropTestSchema = async (name: string): Promise<void> => {
  await withOwnerClient(
    withoutSchema(requiredEnv("DATABASE_MIGRATION_URL")),
    async (client) => {
      await client.query(
        `DROP SCHEMA IF EXISTS ${quoteIdentifier(name)} CASCADE`
      );
    }
  );
};

const workerId = () =>
  process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? "0";

/** Creates, grants and migrates a fresh schema. */
export const createTestSchema = async (): Promise<TestSchema> => {
  const runtimeUrl = requiredEnv("DATABASE_URL");
  const ownerUrl = requiredEnv("DATABASE_MIGRATION_URL");
  const name = `test_${workerId()}_${randomUUID().replaceAll("-", "")}`;
  const runtimeRole = decodeURIComponent(new URL(runtimeUrl).username);

  await withOwnerClient(withoutSchema(ownerUrl), async (client) => {
    await client.query(`CREATE SCHEMA ${quoteIdentifier(name)}`);
    await client.query(
      `GRANT USAGE ON SCHEMA ${quoteIdentifier(name)} TO ${quoteIdentifier(runtimeRole)}`
    );
  });

  const migrationUrl = withSchema(ownerUrl, name);
  try {
    await execFileAsync(process.execPath, [PRISMA_CLI, "migrate", "deploy"], {
      env: { ...process.env, DATABASE_MIGRATION_URL: migrationUrl },
    });
  } catch (error) {
    await dropTestSchema(name);
    const stderr = (error as { stderr?: string }).stderr ?? "";
    throw new Error(`prisma migrate deploy failed for ${name}:\n${stderr}`, {
      cause: error,
    });
  }

  return { databaseUrl: withSchema(runtimeUrl, name), migrationUrl, name };
};

let current: TestSchema | undefined;

/** Schema of the running test file (set by `test/setup-{int,e2e}.ts`). */
export const getTestSchema = (): TestSchema => {
  if (!current) {
    throw new Error(
      "No test schema: getTestSchema() only works in the `int` and `e2e` projects."
    );
  }
  return current;
};

/**
 * Setup entry point: isolates the current test file and points
 * `DATABASE_URL` at its schema. Returns the teardown.
 */
export const isolatePostgresSchema = async (): Promise<() => Promise<void>> => {
  current = await createTestSchema();
  process.env.DATABASE_URL = current.databaseUrl;
  const { name } = current;
  return async () => {
    await dropTestSchema(name);
    current = undefined;
  };
};
