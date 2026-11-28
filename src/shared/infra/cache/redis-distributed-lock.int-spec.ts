import { setTimeout as sleep } from "node:timers/promises";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DistributedLockGateway } from "@/shared/application/gateways/distributed-lock.gateway";
import { LockNotAcquiredError } from "@/shared/core/errors/common-errors";
import { EnvModule } from "@/shared/infra/config/env.module";
import { getTestRedisNamespace, withRedisClient } from "@/test/support/redis";
import { RedisModule } from "./redis.module";

const LONG_TTL_MS = 10_000;

/** A promise plus its `resolve`, to hold `fn` open from the test. */
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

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

  it("runs fn holding the lock and releases it afterwards", async () => {
    const result = await lock.withLock(
      "release:after",
      { ttlMs: LONG_TTL_MS },
      async () => {
        expect(await readLockToken("release:after")).not.toBeNull();
        return 42;
      }
    );

    expect(result.isRight() && result.value).toBe(42);
    await expect(readLockToken("release:after")).resolves.toBeNull();
  });

  it("returns Left(LockNotAcquiredError) to a concurrent caller when waitMs is 0", async () => {
    const entered = deferred();
    const finish = deferred();
    let secondRan = false;

    const first = lock.withLock(
      "concurrent:no-wait",
      { ttlMs: LONG_TTL_MS },
      async () => {
        entered.resolve();
        await finish.promise;
        return "first";
      }
    );
    await entered.promise;

    const second = await lock.withLock(
      "concurrent:no-wait",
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
    const run = (name: string) =>
      lock.withLock(
        "concurrent:wait",
        { ttlMs: LONG_TTL_MS, waitMs: 5000 },
        async () => {
          timeline.push(`${name}:start`);
          await sleep(100);
          timeline.push(`${name}:end`);
          return name;
        }
      );

    const results = await Promise.all([run("a"), run("b"), run("c")]);

    expect(results.every((result) => result.isRight())).toBe(true);
    expect(timeline).toHaveLength(6);
    for (let index = 0; index < timeline.length; index += 2) {
      const [name] = timeline[index]?.split(":") ?? [];
      expect(timeline.slice(index, index + 2)).toEqual([
        `${name}:start`,
        `${name}:end`,
      ]);
    }
  });

  it("gives up with Left after waitMs when the lock stays held", async () => {
    const entered = deferred();
    const finish = deferred();
    const holder = lock.withLock(
      "wait:timeout",
      { ttlMs: LONG_TTL_MS },
      async () => {
        entered.resolve();
        await finish.promise;
      }
    );
    await entered.promise;

    const startedAt = Date.now();
    const waiter = await lock.withLock(
      "wait:timeout",
      { ttlMs: LONG_TTL_MS, waitMs: 300 },
      async () => "never"
    );
    const elapsedMs = Date.now() - startedAt;
    finish.resolve();
    await holder;

    expect(waiter.isLeft()).toBe(true);
    expect(elapsedMs).toBeGreaterThanOrEqual(290);
  });

  it("does not release a lock that expired and was acquired by another owner", async () => {
    const secondEntered = deferred();
    const secondFinish = deferred();
    let second: Promise<unknown> | undefined;

    const first = await lock.withLock(
      "compare-and-delete",
      { ttlMs: 100 },
      async () => {
        await sleep(250);
        second = lock.withLock(
          "compare-and-delete",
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
    await expect(readLockToken("compare-and-delete")).resolves.not.toBeNull();
    const third = await lock.withLock(
      "compare-and-delete",
      { ttlMs: LONG_TTL_MS },
      async () => "third"
    );
    expect(third.isLeft()).toBe(true);

    secondFinish.resolve();
    await second;
    await expect(readLockToken("compare-and-delete")).resolves.toBeNull();
  });

  it("releases the lock and propagates the exception when fn throws", async () => {
    await expect(
      lock.withLock("throws", { ttlMs: LONG_TTL_MS }, () =>
        Promise.reject(new Error("boom"))
      )
    ).rejects.toThrow("boom");

    await expect(readLockToken("throws")).resolves.toBeNull();
    const next = await lock.withLock(
      "throws",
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
        lock.withLock("invalid", options, () => {
          ran = true;
          return Promise.resolve();
        })
      ).rejects.toBeInstanceOf(RangeError);
      expect(ran).toBe(false);
    }
  );
});
