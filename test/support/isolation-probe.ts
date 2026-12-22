import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RedisService } from "@/shared/infra/cache/redis.service";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { createTestApp, type TestApp } from "./create-test-app";
import { getTestMongoDatabase } from "./mongo";
import { getTestSchema } from "./postgres";
import { getTestRedisNamespace } from "./redis";

/** The same row id, document `_id` and key in every file that runs the probe. */
const SHARED_ID = "0190a5d2-6f1e-7c3a-9b4d-15015a7e0000";
const SHARED_KEY = "isolation:probe";
const PROBE_COLLECTION = "isolation_probe";
/** Keeps both files' data alive at the same time when they run in parallel. */
const HOLD_MS = 500;

interface ProbeDocument {
  _id: string;
  label: string;
}

/**
 * Proof of the per-file isolation of the e2e (T3.11): every file that calls it
 * **inserts** the same PostgreSQL row, MongoDB document and Redis key. The
 * writes are insert-only (primary key, `_id`, `SET NX`), so sharing a store
 * with another file, in parallel or in an earlier run, fails the test instead
 * of overwriting silently.
 */
export const describeIsolationProbe = (label: string): void => {
  describe(`per-file isolation (${label})`, () => {
    let testApp: TestApp;
    let prisma: PrismaService;
    let mongo: MongoReadService;
    let redis: RedisService;

    beforeAll(async () => {
      testApp = await createTestApp();
      prisma = testApp.app.get(PrismaService);
      mongo = testApp.app.get(MongoReadService);
      redis = testApp.app.get(RedisService);
    });

    afterAll(async () => {
      await testApp?.close();
    });

    it("boots the app on this file's own schema, database and namespace", async () => {
      const [row] = await prisma.client.$queryRaw<
        { schema: string }[]
      >`SELECT current_schema() AS schema`;

      expect(row?.schema).toBe(getTestSchema().name);
      expect(mongo.collection(PROBE_COLLECTION).dbName).toBe(
        getTestMongoDatabase().name
      );
      expect(redis.keyPrefix.startsWith(getTestRedisNamespace())).toBe(true);
    });

    it("writes the shared row, document and key and sees only its own", async () => {
      await prisma.client.outboxEvent.create({
        data: {
          aggregateId: SHARED_ID,
          eventVersion: 1,
          headers: {},
          id: SHARED_ID,
          occurredAt: new Date(),
          payload: { label },
          topic: "testing.isolation.probed.v1",
        },
      });
      await mongo
        .collection<ProbeDocument>(PROBE_COLLECTION)
        .insertOne({ _id: SHARED_ID, label });
      await expect(
        redis.client.set(SHARED_KEY, label, "EX", 60, "NX")
      ).resolves.toBe("OK");

      await sleep(HOLD_MS);

      const rows = await prisma.client.outboxEvent.findMany({
        where: { id: SHARED_ID },
      });
      expect(rows.map((row) => row.payload)).toEqual([{ label }]);
      await expect(
        mongo.collection<ProbeDocument>(PROBE_COLLECTION).find({}).toArray()
      ).resolves.toEqual([{ _id: SHARED_ID, label }]);
      await expect(redis.client.get(SHARED_KEY)).resolves.toBe(label);
    });
  });
};
