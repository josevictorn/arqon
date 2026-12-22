import { describe, expect, it } from "vitest";
import { describeDistributedLockContract } from "@/test/contracts/distributed-lock.contract";
import { ManualClock } from "./fake-clock";
import { FakeDistributedLock } from "./fake-distributed-lock";

describeDistributedLockContract("FakeDistributedLock", () => {
  const clock = new ManualClock();
  const lock = new FakeDistributedLock(clock.now);
  return {
    elapse: (ms) => {
      clock.advance(ms);
      return Promise.resolve();
    },
    isHeld: async (key) => lock.isHeld(key),
    lock,
  };
});

describe("FakeDistributedLock (defaults)", () => {
  it("uses the real clock by default", async () => {
    const lock = new FakeDistributedLock();

    const result = await lock.withLock("k", { ttlMs: 1000 }, async () =>
      lock.isHeld("k")
    );

    expect(result.isRight() && result.value).toBe(true);
    expect(lock.isHeld("k")).toBe(false);
  });
});
