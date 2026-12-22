import { randomUUID } from "node:crypto";
import type { MongoClient } from "mongodb";

/**
 * Per-file MongoDB isolation for `int` and `e2e` tests (T3.06, T3.11).
 *
 * Each test file gets its own database `test_<worker>_<uuid>`:
 * `MONGODB_URI` points at it while the file runs and it is dropped
 * (`dropDatabase`) at the end. MongoDB creates the database on first write,
 * so there is nothing to create upfront.
 */

/**
 * `scheme://hosts[/database][?options]`. Regex instead of `new URL()`: the
 * WHATWG parser rejects multi-host replica set URIs.
 */
const MONGODB_URI_PARTS =
  /^(?<base>mongodb(?:\+srv)?:\/\/[^/?]+)(?:\/(?<database>[^?]*))?(?<query>\?.*)?$/u;

export interface TestMongoDatabase {
  /** Database name, e.g. `test_3_0f9c…`. */
  readonly name: string;
  /** `MONGODB_URI` pointing at the database. */
  readonly uri: string;
}

const requiredUri = () => {
  const value = process.env.MONGODB_URI;
  if (!value) {
    throw new Error("MONGODB_URI is required by the integration tests.");
  }
  return value;
};

/** Same URI (hosts and options), another database. */
export const withMongoDatabase = (uri: string, database: string): string => {
  const groups = MONGODB_URI_PARTS.exec(uri)?.groups;
  if (!groups) {
    throw new Error("MONGODB_URI is not a mongodb:// URI.");
  }
  return `${groups.base}/${database}${groups.query ?? ""}`;
};

/** Runs `fn` with a short-lived client on the current `MONGODB_URI`. */
export const withMongoClient = async <T>(
  fn: (client: MongoClient) => Promise<T>
): Promise<T> => {
  // Loaded on use, never at import: `test/setup-e2e.ts` imports this file
  // before `test/tracing.e2e-spec.ts` registers its SDK, and the MongoDB
  // instrumentation only patches a driver loaded after it (T3.11).
  const { MongoClient: Client } = await import("mongodb");
  const client = new Client(requiredUri());
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
};

export const dropTestMongoDatabase = async (name: string): Promise<void> => {
  await withMongoClient(async (client) => {
    await client.db(name).dropDatabase();
  });
};

const workerId = () =>
  process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? "0";

export const createTestMongoDatabase = (): TestMongoDatabase => {
  const name = `test_${workerId()}_${randomUUID().replaceAll("-", "")}`;
  return { name, uri: withMongoDatabase(requiredUri(), name) };
};

let current: TestMongoDatabase | undefined;

/** Database of the running test file (set by `test/setup-{int,e2e}.ts`). */
export const getTestMongoDatabase = (): TestMongoDatabase => {
  if (!current) {
    throw new Error(
      "No test database: getTestMongoDatabase() only works in the `int` and `e2e` projects."
    );
  }
  return current;
};

/**
 * Setup entry point: isolates the current test file and points `MONGODB_URI`
 * at its database. Returns the teardown.
 */
export const isolateMongoDatabase = (): (() => Promise<void>) => {
  current = createTestMongoDatabase();
  process.env.MONGODB_URI = current.uri;
  const { name } = current;
  return async () => {
    await dropTestMongoDatabase(name);
    current = undefined;
  };
};
