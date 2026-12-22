import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { prefixMatchPattern } from "@/shared/infra/cache/redis-key-utils";

/**
 * Per-file Redis isolation for `int` and `e2e` tests (T3.07, T3.11).
 *
 * Each test file gets its own key namespace `test:<worker>:<uuid>:`:
 * `REDIS_KEY_NAMESPACE` points at it while the file runs, so every physical
 * key is `test:<worker>:<uuid>:${APP_SLUG}:…`, and the namespace is cleaned
 * by `SCAN` + `UNLINK` at the end. Never `FLUSHALL` / `FLUSHDB`: the Redis
 * is shared with the other workers (and with the developer's own data).
 */

const SCAN_COUNT = 500;

const requiredUrl = () => {
  const value = process.env.REDIS_URL;
  if (!value) {
    throw new Error("REDIS_URL is required by the integration tests.");
  }
  return value;
};

/**
 * Runs `fn` with a short-lived client **without** `keyPrefix`, to inspect
 * physical keys.
 */
export const withRedisClient = async <T>(
  fn: (client: Redis) => Promise<T>
): Promise<T> => {
  const client = new Redis(requiredUrl(), { lazyConnect: true });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.quit();
  }
};

/** Every physical key that starts with `prefix`, via `SCAN` (never `KEYS`). */
export const scanPhysicalKeys = (prefix: string): Promise<string[]> =>
  withRedisClient(async (client) => {
    const keys: string[] = [];
    let cursor = "0";
    do {
      // biome-ignore lint/performance/noAwaitInLoops: each SCAN page needs the cursor of the previous one.
      const [next, page] = await client.scan(
        cursor,
        "MATCH",
        prefixMatchPattern(prefix),
        "COUNT",
        SCAN_COUNT
      );
      keys.push(...page);
      cursor = next;
    } while (cursor !== "0");
    return keys;
  });

export const dropTestRedisNamespace = async (
  namespace: string
): Promise<void> => {
  const keys = await scanPhysicalKeys(namespace);
  if (keys.length === 0) {
    return;
  }
  const batches = Array.from(
    { length: Math.ceil(keys.length / SCAN_COUNT) },
    (_, index) => keys.slice(index * SCAN_COUNT, (index + 1) * SCAN_COUNT)
  );
  await withRedisClient(async (client) => {
    await Promise.all(batches.map((batch) => client.unlink(...batch)));
  });
};

const workerId = () =>
  process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? "0";

export const createTestRedisNamespace = (): string =>
  `test:${workerId()}:${randomUUID().replaceAll("-", "")}:`;

let current: string | undefined;

/** Key namespace of the running test file (set by `test/setup-{int,e2e}.ts`). */
export const getTestRedisNamespace = (): string => {
  if (!current) {
    throw new Error(
      "No test namespace: getTestRedisNamespace() only works in the `int` and `e2e` projects."
    );
  }
  return current;
};

/**
 * Setup entry point: isolates the current test file and points
 * `REDIS_KEY_NAMESPACE` at its namespace. Returns the teardown.
 */
export const isolateRedisNamespace = (): (() => Promise<void>) => {
  const namespace = createTestRedisNamespace();
  current = namespace;
  process.env.REDIS_KEY_NAMESPACE = namespace;
  return async () => {
    await dropTestRedisNamespace(namespace);
    current = undefined;
  };
};
