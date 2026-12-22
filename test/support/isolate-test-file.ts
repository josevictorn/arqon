import { afterAll, beforeAll } from "vitest";
import { isolateMongoDatabase } from "./mongo";
import { isolatePostgresSchema } from "./postgres";
import { isolateRedisNamespace } from "./redis";

/** Creating and migrating a schema takes a few seconds under parallel load. */
const ISOLATION_TIMEOUT_MS = 60_000;

/**
 * Registers the per-file isolation hooks of the `int` and `e2e` projects
 * (T3.05a, T3.06, T3.07, T3.11): a migrated PostgreSQL schema
 * (`DATABASE_URL`), a MongoDB database (`MONGODB_URI`) and a Redis key
 * namespace (`REDIS_KEY_NAMESPACE`), all named `test_<worker>_<uuid>` /
 * `test:<worker>:<uuid>:` and removed at the end of the file.
 *
 * Called from a setup file, so the hooks run before the file's own
 * `beforeAll` and after its `afterAll` (hooks run as a stack): read the envs
 * inside hooks, never at module top level.
 */
export const isolateTestFile = (): void => {
  let teardowns: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    teardowns = [isolateMongoDatabase(), isolateRedisNamespace()];
    teardowns.push(await isolatePostgresSchema());
  }, ISOLATION_TIMEOUT_MS);

  afterAll(async () => {
    await Promise.all(teardowns.map((teardown) => teardown()));
    teardowns = [];
  });
};
