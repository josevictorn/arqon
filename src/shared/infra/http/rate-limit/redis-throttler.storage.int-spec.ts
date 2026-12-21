import { setTimeout as sleep } from "node:timers/promises";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RedisModule } from "@/shared/infra/cache/redis.module";
import { EnvModule } from "@/shared/infra/config/env.module";
import { getTestRedisNamespace, withRedisClient } from "@/test/support/redis";
import { RedisThrottlerStorage } from "./redis-throttler.storage";

const MINUTE_MS = 60_000;
const CONCURRENT_HITS = 20;

describe("RedisThrottlerStorage (int)", () => {
  let moduleRef: TestingModule;
  let storage: RedisThrottlerStorage;

  const physicalKey = (key: string) =>
    `${getTestRedisNamespace()}${process.env.APP_SLUG}:rate-limit:{${key}}`;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [EnvModule, RedisModule],
      providers: [RedisThrottlerStorage],
    }).compile();
    await moduleRef.init();
    storage = moduleRef.get(RedisThrottlerStorage);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it("counts 20 concurrent hits atomically: count 20, each hit sees a distinct total", async () => {
    const key = "default:concurrent";

    const records = await Promise.all(
      Array.from({ length: CONCURRENT_HITS }, () =>
        storage.increment(key, MINUTE_MS, 100, MINUTE_MS, "default")
      )
    );

    expect(
      records.map((record) => record.totalHits).sort((a, b) => a - b)
    ).toEqual(Array.from({ length: CONCURRENT_HITS }, (_, index) => index + 1));
    expect(records.every((record) => !record.isBlocked)).toBe(true);
    const [count, ttlMs] = await withRedisClient((client) =>
      Promise.all([client.get(physicalKey(key)), client.pttl(physicalKey(key))])
    );
    expect(count).toBe(String(CONCURRENT_HITS));
    expect(ttlMs).toBeGreaterThan(0);
    expect(ttlMs).toBeLessThanOrEqual(MINUTE_MS);
  });

  it("sets the TTL only on the first hit: later hits never extend the window", async () => {
    const key = "default:window-start";
    const windowMs = 2000;
    const pauseMs = 300;
    await storage.increment(key, windowMs, 100, windowMs, "default");
    await sleep(pauseMs);

    await Promise.all(
      Array.from({ length: CONCURRENT_HITS }, () =>
        storage.increment(key, windowMs, 100, windowMs, "default")
      )
    );

    const ttlMs = await withRedisClient((client) =>
      client.pttl(physicalKey(key))
    );
    // A PEXPIRE on any later hit would put it back near `windowMs`.
    expect(ttlMs).toBeGreaterThan(0);
    expect(ttlMs).toBeLessThanOrEqual(windowMs - pauseMs);
  });

  it("reports the window in whole seconds while under the limit", async () => {
    const record = await storage.increment(
      "default:window",
      MINUTE_MS,
      5,
      MINUTE_MS,
      "default"
    );

    expect(record).toEqual({
      isBlocked: false,
      timeToBlockExpire: 0,
      timeToExpire: 60,
      totalHits: 1,
    });
  });

  it("blocks over the limit and stops counting while blocked", async () => {
    const key = "default:block";
    const hit = () =>
      storage.increment(key, MINUTE_MS, 2, MINUTE_MS, "default");
    await hit();
    await hit();

    const third = await hit();
    const fourth = await hit();

    expect(third).toMatchObject({
      isBlocked: true,
      timeToBlockExpire: 60,
      totalHits: 3,
    });
    expect(fourth).toMatchObject({ isBlocked: true, totalHits: 3 });
    expect(fourth.timeToBlockExpire).toBeGreaterThan(0);
  });

  it("lets the caller in again once the block expires", async () => {
    const key = "default:unblock";
    const hit = () => storage.increment(key, 100, 1, 100, "default");
    await hit();
    expect((await hit()).isBlocked).toBe(true);

    await sleep(150);

    await expect(hit()).resolves.toMatchObject({
      isBlocked: false,
      totalHits: 1,
    });
  });

  it("rejects a non-positive ttl, limit or block duration", async () => {
    await expect(
      storage.increment("default:bad", 0, 1, 1, "default")
    ).rejects.toThrow(RangeError);
    await expect(
      storage.increment("default:bad", 1, 0, 1, "default")
    ).rejects.toThrow(RangeError);
    await expect(
      storage.increment("default:bad", 1, 1, 1.5, "default")
    ).rejects.toThrow(RangeError);
  });
});
