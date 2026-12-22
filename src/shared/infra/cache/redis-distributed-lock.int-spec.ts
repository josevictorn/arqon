import { setTimeout as sleep } from "node:timers/promises";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DistributedLockGateway } from "@/shared/application/gateways/distributed-lock.gateway";
import { EnvModule } from "@/shared/infra/config/env.module";
import { describeDistributedLockContract } from "@/test/contracts/distributed-lock.contract";
import { getTestRedisNamespace, withRedisClient } from "@/test/support/redis";
import { RedisModule } from "./redis.module";

describe("RedisDistributedLock (int)", () => {
  let moduleRef: TestingModule;
  let lock: DistributedLockGateway;

  const physicalLockKey = (key: string) =>
    `${getTestRedisNamespace()}${process.env.APP_SLUG}:lock:${key}`;

  const readLockToken = (key: string) =>
    withRedisClient((client) => client.get(physicalLockKey(key)));

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [EnvModule, RedisModule],
    }).compile();
    await moduleRef.init();
    lock = moduleRef.get(DistributedLockGateway);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  // T3.11: the behaviour shared with the FakeDistributedLock.
  describeDistributedLockContract("RedisDistributedLock", () => ({
    elapse: (ms) => sleep(ms),
    isHeld: async (key) => (await readLockToken(key)) !== null,
    lock,
  }));

  it("keeps the lock apart from cache keys, under the lock: namespace with a PX TTL", async () => {
    await lock.withLock("layout", { ttlMs: 10_000 }, async () => {
      const ttlMs = await withRedisClient((client) =>
        client.pttl(physicalLockKey("layout"))
      );
      expect(ttlMs).toBeGreaterThan(0);
      expect(ttlMs).toBeLessThanOrEqual(10_000);
    });
  });
});
