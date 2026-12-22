import { setTimeout as sleep } from "node:timers/promises";
import {
  DistributedLockGateway,
  type LockOptions,
} from "@/shared/application/gateways/distributed-lock.gateway";
import { LockNotAcquiredError } from "@/shared/core/errors/common-errors";
import { type Either, left, right } from "@/shared/core/logic/either";
import {
  assertNonNegativeInteger,
  assertPositiveInteger,
} from "@/shared/infra/cache/redis-key-utils";
import type { Clock } from "./fake-clock";

/** Real time between two attempts while waiting for a held lock. */
const POLL_MS = 5;

interface Holder {
  readonly expiresAt: number;
  readonly token: symbol;
}

/**
 * `DistributedLockGateway` in memory (T3.11), with the semantics of the
 * `RedisDistributedLock` proved by
 * `test/contracts/distributed-lock.contract.ts`: mutual exclusion per key,
 * `Left(LockNotAcquiredError)` after `waitMs`, release in `finally` only by
 * the owner (a lock that expired by `ttlMs` and was taken by another caller
 * is left alone). The TTL follows the injected clock; `waitMs` is real time.
 */
export class FakeDistributedLock extends DistributedLockGateway {
  private readonly holders = new Map<string, Holder>();

  constructor(private readonly now: Clock = Date.now) {
    super();
  }

  /** Whether `key` is held right now (for assertions). */
  isHeld(key: string): boolean {
    const holder = this.holders.get(key);
    return holder !== undefined && holder.expiresAt > this.now();
  }

  async withLock<T>(
    key: string,
    { ttlMs, waitMs = 0 }: LockOptions,
    fn: () => Promise<T>
  ): Promise<Either<LockNotAcquiredError, T>> {
    assertPositiveInteger("ttlMs", ttlMs);
    assertNonNegativeInteger("waitMs", waitMs);
    const token = Symbol(key);

    if (!(await this.acquire(key, token, ttlMs, waitMs))) {
      return left(new LockNotAcquiredError());
    }
    try {
      return right(await fn());
    } finally {
      if (this.holders.get(key)?.token === token) {
        this.holders.delete(key);
      }
    }
  }

  private async acquire(
    key: string,
    token: symbol,
    ttlMs: number,
    waitMs: number
  ): Promise<boolean> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      if (!this.isHeld(key)) {
        this.holders.set(key, { expiresAt: this.now() + ttlMs, token });
        return true;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return false;
      }
      // biome-ignore lint/performance/noAwaitInLoops: each attempt waits for the previous one.
      await sleep(Math.min(POLL_MS, remainingMs));
    }
  }
}
