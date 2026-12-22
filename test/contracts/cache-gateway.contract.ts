import { beforeEach, describe, expect, it } from "vitest";
import type { CacheGateway } from "@/shared/application/gateways/cache.gateway";

const ONE_HOUR = 3600;

export interface CacheGatewayContractFixture {
  readonly cache: CacheGateway;
  /** Lets `ms` pass for the TTLs: real time (Redis) or the fake's clock. */
  elapse: (ms: number) => Promise<void>;
}

/**
 * Shared behaviour of every `CacheGateway` (T3.07): runs against the
 * `RedisCacheAdapter` (int) and the `FakeCacheGateway` (unit), so the fake
 * cannot drift from the real one (T3.11). Keys are unique per test: a real
 * Redis keeps them for the whole file.
 */
export const describeCacheGatewayContract = (
  name: string,
  setup: () => CacheGatewayContractFixture
): void => {
  describe(`${name} — CacheGateway contract`, () => {
    let f: CacheGatewayContractFixture;
    let key: (suffix: string) => string;
    let run = 0;

    beforeEach(() => {
      f = setup();
      run += 1;
      const scope = `contract:${run}:`;
      key = (suffix) => `${scope}${suffix}`;
    });

    it("returns an equal JSON value after set, and null on a miss", async () => {
      const value = { features: ["sso"], quotas: { max_members: 25 } };
      await f.cache.set(key("value"), value, { ttlSeconds: ONE_HOUR });

      await expect(f.cache.get(key("value"))).resolves.toEqual(value);
      await expect(f.cache.get(key("missing"))).resolves.toBeNull();
    });

    it("stores JSON without reviving: a Date comes back as an ISO string", async () => {
      const renewsAt = new Date("2026-12-01T00:00:00.000Z");
      await f.cache.set(key("date"), { renewsAt }, { ttlSeconds: ONE_HOUR });

      await expect(f.cache.get(key("date"))).resolves.toEqual({
        renewsAt: "2026-12-01T00:00:00.000Z",
      });
    });

    it("replaces a previous value", async () => {
      await f.cache.set(key("replace"), 1, { ttlSeconds: ONE_HOUR });
      await f.cache.set(key("replace"), 2, { ttlSeconds: ONE_HOUR });

      await expect(f.cache.get(key("replace"))).resolves.toBe(2);
    });

    it("expires the value after its TTL", async () => {
      await f.cache.set(key("ttl"), { ok: true }, { ttlSeconds: 1 });
      await expect(f.cache.get(key("ttl"))).resolves.toEqual({ ok: true });

      await f.elapse(1100);

      await expect(f.cache.get(key("ttl"))).resolves.toBeNull();
    });

    it("deletes one key; a missing key is not an error", async () => {
      await f.cache.set(key("delete:me"), 1, { ttlSeconds: ONE_HOUR });
      await f.cache.set(key("delete:keep"), 2, { ttlSeconds: ONE_HOUR });

      await f.cache.delete(key("delete:me"));
      await f.cache.delete(key("delete:never-existed"));

      await expect(f.cache.get(key("delete:me"))).resolves.toBeNull();
      await expect(f.cache.get(key("delete:keep"))).resolves.toBe(2);
    });

    it("deleteByPrefix removes only the keys that start with the prefix", async () => {
      await f.cache.set(key("org:A:1"), "a1", { ttlSeconds: ONE_HOUR });
      await f.cache.set(key("org:A:2"), "a2", { ttlSeconds: ONE_HOUR });
      await f.cache.set(key("org:AB:1"), "ab", { ttlSeconds: ONE_HOUR });
      await f.cache.set(key("org:B:1"), "b", { ttlSeconds: ONE_HOUR });

      await f.cache.deleteByPrefix(key("org:A:"));

      await expect(f.cache.get(key("org:A:1"))).resolves.toBeNull();
      await expect(f.cache.get(key("org:A:2"))).resolves.toBeNull();
      await expect(f.cache.get(key("org:AB:1"))).resolves.toBe("ab");
      await expect(f.cache.get(key("org:B:1"))).resolves.toBe("b");
    });

    it("deleteByPrefix treats glob characters literally", async () => {
      await f.cache.set(key("glob*:1"), 1, { ttlSeconds: ONE_HOUR });
      await f.cache.set(key("globber:1"), 2, { ttlSeconds: ONE_HOUR });

      await f.cache.deleteByPrefix(key("glob*"));

      await expect(f.cache.get(key("glob*:1"))).resolves.toBeNull();
      await expect(f.cache.get(key("globber:1"))).resolves.toBe(2);
    });

    it.each([0, -5, 1.5])(
      "rejects ttlSeconds=%s without writing",
      async (ttlSeconds) => {
        await expect(
          f.cache.set(key("invalid:ttl"), "x", { ttlSeconds })
        ).rejects.toBeInstanceOf(RangeError);
        await expect(f.cache.get(key("invalid:ttl"))).resolves.toBeNull();
      }
    );

    it("rejects a value JSON cannot represent", async () => {
      await expect(
        f.cache.set(key("invalid:value"), undefined, { ttlSeconds: ONE_HOUR })
      ).rejects.toBeInstanceOf(TypeError);
    });

    it("rejects an empty prefix instead of wiping everything", async () => {
      await expect(f.cache.deleteByPrefix("")).rejects.toBeInstanceOf(
        RangeError
      );
    });
  });
};
