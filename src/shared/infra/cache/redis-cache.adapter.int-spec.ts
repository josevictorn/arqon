import { setTimeout as sleep } from "node:timers/promises";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CacheGateway } from "@/shared/application/gateways/cache.gateway";
import { EnvModule } from "@/shared/infra/config/env.module";
import { describeCacheGatewayContract } from "@/test/contracts/cache-gateway.contract";
import {
  getTestRedisNamespace,
  scanPhysicalKeys,
  withRedisClient,
} from "@/test/support/redis";
import { RedisModule } from "./redis.module";
import { SCAN_COUNT } from "./redis-cache.adapter";

const TEST_NAMESPACE = /^test:\d+:[0-9a-f]{32}:$/u;
const ONE_HOUR = 3600;

describe("RedisCacheAdapter (int)", () => {
  let moduleRef: TestingModule;
  let cache: CacheGateway;
  /** `test:<worker>:<uuid>:${APP_SLUG}:` */
  let physicalPrefix: string;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [EnvModule, RedisModule],
    }).compile();
    await moduleRef.init();
    cache = moduleRef.get(CacheGateway);
    physicalPrefix = `${getTestRedisNamespace()}${process.env.APP_SLUG}:`;
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  // T3.11: the behaviour shared with the FakeCacheGateway.
  describeCacheGatewayContract("RedisCacheAdapter", () => ({
    cache,
    elapse: (ms) => sleep(ms),
  }));

  it("writes the physical key under the worker namespace and APP_SLUG, with a TTL", async () => {
    await cache.set("prefix:check", "value", { ttlSeconds: ONE_HOUR });

    expect(getTestRedisNamespace()).toMatch(TEST_NAMESPACE);
    const physicalKey = `${physicalPrefix}prefix:check`;
    await expect(scanPhysicalKeys(`${physicalPrefix}prefix:`)).resolves.toEqual(
      [physicalKey]
    );
    const ttl = await withRedisClient((client) => client.ttl(physicalKey));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(ONE_HOUR);
  });

  it("deleteByPrefix removes every key of org A across SCAN pages and keeps org B", async () => {
    const keysOfA = SCAN_COUNT * 2 + 50;
    await Promise.all(
      Array.from({ length: keysOfA }, (_, index) =>
        cache.set(`permissions:org:A:user:${index}`, index, {
          ttlSeconds: ONE_HOUR,
        })
      )
    );
    await cache.set("permissions:org:B:user:1", "b", { ttlSeconds: ONE_HOUR });
    await cache.set("permissions:org:AB:user:1", "ab", {
      ttlSeconds: ONE_HOUR,
    });

    await cache.deleteByPrefix("permissions:org:A:");

    await expect(
      scanPhysicalKeys(`${physicalPrefix}permissions:org:A:`)
    ).resolves.toEqual([]);
    await expect(cache.get("permissions:org:B:user:1")).resolves.toBe("b");
    await expect(cache.get("permissions:org:AB:user:1")).resolves.toBe("ab");
  });

  it("never touches keys outside its own namespace", async () => {
    const foreignKey = `${getTestRedisNamespace()}other-app:permissions:org:A:1`;
    await withRedisClient((client) =>
      client.set(foreignKey, "foreign", "EX", ONE_HOUR)
    );

    await cache.deleteByPrefix("permissions:org:A:");

    await expect(
      withRedisClient((client) => client.get(foreignKey))
    ).resolves.toBe("foreign");
  });
});
