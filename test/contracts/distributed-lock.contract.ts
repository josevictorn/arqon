import { setTimeout as sleep } from "node:timers/promises";
import { beforeEach, describe, expect, it } from "vitest";
import type { DistributedLockGateway } from "@/shared/application/gateways/distributed-lock.gateway";
import { LockNotAcquiredError } from "@/shared/core/errors/common-errors";

const LONG_TTL_MS = 10_000;

export interface DistributedLockContractFixture {
  /** Lets `ms` pass for the lock TTL: real time (Redis) or the fake's clock. */
  elapse: (ms: number) => Promise<void>;
  /** Whether someone holds the lock on `key` right now. */
  isHeld: (key: string) => Promise<boolean>;
  readonly lock: DistributedLockGateway;
}

/** A promise plus its `resolve`, to hold `fn` open from the test. */
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/**
 * Shared behaviour of every `DistributedLockGateway` (T3.07): runs against
 * the `RedisDistributedLock` (int) and the `FakeDistributedLock` (unit), so
 * the fake cannot drift from the real one (T3.11).
 */
export const describeDistributedLockContract = (
  name: string,
  setup: () => DistributedLockContractFixture
): void => {
  describe(`${name} — DistributedLockGateway contract`, () => {
    let f: DistributedLockContractFixture;
    let key: (suffix: string) => string;
    let run = 0;

    beforeEach(() => {
      f = setup();
      run += 1;
      const scope = `contract:${run}:`;
      key = (suffix) => `${scope}${suffix}`;
    });

    it("runs fn holding the lock and releases it afterwards", async () => {
      const result = await f.lock.withLock(
        key("release"),
        { ttlMs: LONG_TTL_MS },
        async () => {
          expect(await f.isHeld(key("release"))).toBe(true);
          return 42;
        }
      );

      expect(result.isRight() && result.value).toBe(42);
      await expect(f.isHeld(key("release"))).resolves.toBe(false);
    });

    it("returns Left(LockNotAcquiredError) to a concurrent caller when waitMs is 0", async () => {
      const entered = deferred();
      const finish = deferred();
      let secondRan = false;

      const first = f.lock.withLock(
        key("no-wait"),
        { ttlMs: LONG_TTL_MS },
        async () => {
          entered.resolve();
          await finish.promise;
          return "first";
        }
      );
      await entered.promise;

      const second = await f.lock.withLock(
        key("no-wait"),
        { ttlMs: LONG_TTL_MS, waitMs: 0 },
        () => {
          secondRan = true;
          return Promise.resolve("second");
        }
      );
      finish.resolve();

      expect(second.isLeft() && second.value).toBeInstanceOf(
        LockNotAcquiredError
      );
      expect(secondRan).toBe(false);
      const firstResult = await first;
      expect(firstResult.isRight() && firstResult.value).toBe("first");
    });

    it("runs concurrent callers one at a time when they wait", async () => {
      const timeline: string[] = [];
      const runLocked = (who: string) =>
        f.lock.withLock(
          key("wait"),
          { ttlMs: LONG_TTL_MS, waitMs: 5000 },
          async () => {
            timeline.push(`${who}:start`);
            await sleep(50);
            timeline.push(`${who}:end`);
            return who;
          }
        );

      const results = await Promise.all(["a", "b", "c"].map(runLocked));

      expect(results.every((result) => result.isRight())).toBe(true);
      expect(timeline).toHaveLength(6);
      for (let index = 0; index < timeline.length; index += 2) {
        const [who] = timeline[index]?.split(":") ?? [];
        expect(timeline.slice(index, index + 2)).toEqual([
          `${who}:start`,
          `${who}:end`,
        ]);
      }
    });

    it("gives up with Left after waitMs when the lock stays held", async () => {
      const entered = deferred();
      const finish = deferred();
      const holder = f.lock.withLock(
        key("timeout"),
        { ttlMs: LONG_TTL_MS },
        async () => {
          entered.resolve();
          await finish.promise;
        }
      );
      await entered.promise;

      const startedAt = Date.now();
      const waiter = await f.lock.withLock(
        key("timeout"),
        { ttlMs: LONG_TTL_MS, waitMs: 200 },
        async () => "never"
      );
      const elapsedMs = Date.now() - startedAt;
      finish.resolve();
      await holder;

      expect(waiter.isLeft()).toBe(true);
      expect(elapsedMs).toBeGreaterThanOrEqual(190);
    });

    it("does not release a lock that expired and was acquired by another owner", async () => {
      const secondEntered = deferred();
      const secondFinish = deferred();
      let second: Promise<unknown> | undefined;

      const first = await f.lock.withLock(
        key("cad"),
        { ttlMs: 100 },
        async () => {
          await f.elapse(250);
          second = f.lock.withLock(
            key("cad"),
            { ttlMs: LONG_TTL_MS },
            async () => {
              secondEntered.resolve();
              await secondFinish.promise;
            }
          );
          await secondEntered.promise;
        }
      );

      expect(first.isRight()).toBe(true);
      await expect(f.isHeld(key("cad"))).resolves.toBe(true);
      const third = await f.lock.withLock(
        key("cad"),
        { ttlMs: LONG_TTL_MS },
        async () => "third"
      );
      expect(third.isLeft()).toBe(true);

      secondFinish.resolve();
      await second;
      await expect(f.isHeld(key("cad"))).resolves.toBe(false);
    });

    it("releases the lock and propagates the exception when fn throws", async () => {
      await expect(
        f.lock.withLock(key("throws"), { ttlMs: LONG_TTL_MS }, () =>
          Promise.reject(new Error("boom"))
        )
      ).rejects.toThrow("boom");

      await expect(f.isHeld(key("throws"))).resolves.toBe(false);
      const next = await f.lock.withLock(
        key("throws"),
        { ttlMs: LONG_TTL_MS },
        async () => "next"
      );
      expect(next.isRight() && next.value).toBe("next");
    });

    it.each([[{ ttlMs: 0 }], [{ ttlMs: 1.5 }], [{ ttlMs: 1000, waitMs: -1 }]])(
      "rejects invalid options %j without running fn",
      async (options) => {
        let ran = false;

        await expect(
          f.lock.withLock(key("invalid"), options, () => {
            ran = true;
            return Promise.resolve();
          })
        ).rejects.toBeInstanceOf(RangeError);
        expect(ran).toBe(false);
      }
    );
  });
};
