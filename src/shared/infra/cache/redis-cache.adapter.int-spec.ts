import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CacheGateway } from "@/shared/application/gateways/cache.gateway";
import { EnvModule } from "@/shared/infra/config/env.module";
import {
  getTestRedisNamespace,
  scanPhysicalKeys,
  withRedisClient,
} from "@/test/support/redis";
import { RedisModule } from "./redis.module";
import { SCAN_COUNT } from "./redis-cache.adapter";

const TEST_NAMESPACE = /^test:\d+:[0-9a-f]{32}:$/u;
const ONE_HOUR = 3600;

interface Entitlements {
  features: string[];
  planCode: string;
  quotas: { max_members: number };
  renewsAt: string;
}

const entitlements: Entitlements = {
  features: ["sso", "audit_log"],
  planCode: "pro",
  quotas: { max_members: 25 },
  renewsAt: "2026-12-01T00:00:00.000Z",
};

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

  it("returns an equal object after set, and null on a miss", async () => {
    await cache.set("billing:entitlements:org-1", entitlements, {
      ttlSeconds: ONE_HOUR,
    });

    await expect(
      cache.get<Entitlements>("billing:entitlements:org-1")
    ).resolves.toEqual(entitlements);
    await expect(cache.get("billing:entitlements:missing")).resolves.toBeNull();
  });

  it("expires the value after its TTL", async () => {
    await cache.set("ttl:short", { ok: true }, { ttlSeconds: 1 });
    await expect(cache.get("ttl:short")).resolves.toEqual({ ok: true });

    await vi.waitFor(
      async () => {
        await expect(cache.get("ttl:short")).resolves.toBeNull();
      },
      { interval: 100, timeout: 3000 }
    );
  });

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

  it("deletes one key", async () => {
    await cache.set("delete:me", 1, { ttlSeconds: ONE_HOUR });
    await cache.set("delete:keep", 2, { ttlSeconds: ONE_HOUR });

    await cache.delete("delete:me");
    await cache.delete("delete:never-existed");

    await expect(cache.get("delete:me")).resolves.toBeNull();
    await expect(cache.get("delete:keep")).resolves.toBe(2);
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

  it("deleteByPrefix treats glob characters in the prefix literally", async () => {
    await cache.set("glob*:1", 1, { ttlSeconds: ONE_HOUR });
    await cache.set("globber:1", 2, { ttlSeconds: ONE_HOUR });

    await cache.deleteByPrefix("glob*");

    await expect(cache.get("glob*:1")).resolves.toBeNull();
    await expect(cache.get("globber:1")).resolves.toBe(2);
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

  it.each([0, -5, 1.5])(
    "rejects ttlSeconds=%s without writing",
    async (ttlSeconds) => {
      await expect(
        cache.set("invalid:ttl", "x", { ttlSeconds })
      ).rejects.toBeInstanceOf(RangeError);
      await expect(cache.get("invalid:ttl")).resolves.toBeNull();
    }
  );

  it("rejects a value JSON cannot represent", async () => {
    await expect(
      cache.set("invalid:value", undefined, { ttlSeconds: ONE_HOUR })
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("rejects an empty prefix instead of wiping the namespace", async () => {
    await expect(cache.deleteByPrefix("")).rejects.toBeInstanceOf(RangeError);
  });
});
