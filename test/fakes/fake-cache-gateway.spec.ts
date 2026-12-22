import { describe, expect, it } from "vitest";
import { describeCacheGatewayContract } from "@/test/contracts/cache-gateway.contract";
import { FakeCacheGateway } from "./fake-cache-gateway";
import { ManualClock } from "./fake-clock";

describeCacheGatewayContract("FakeCacheGateway", () => {
  const clock = new ManualClock();
  return {
    cache: new FakeCacheGateway(clock.now),
    elapse: (ms) => {
      clock.advance(ms);
      return Promise.resolve();
    },
  };
});

describe("FakeCacheGateway (fake-only helpers)", () => {
  it("lists only live keys, sorted", async () => {
    const clock = new ManualClock();
    const cache = new FakeCacheGateway(clock.now);
    await cache.set("b", 1, { ttlSeconds: 60 });
    await cache.set("a", 1, { ttlSeconds: 60 });
    await cache.set("short", 1, { ttlSeconds: 1 });

    clock.advance(1000);

    expect(cache.keys()).toEqual(["a", "b"]);
  });

  it("uses the real clock by default", async () => {
    const cache = new FakeCacheGateway();
    await cache.set("k", "v", { ttlSeconds: 60 });

    await expect(cache.get("k")).resolves.toBe("v");
  });
});
