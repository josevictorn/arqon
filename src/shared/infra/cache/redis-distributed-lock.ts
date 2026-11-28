import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Injectable } from "@nestjs/common";
import {
  DistributedLockGateway,
  type LockOptions,
} from "@/shared/application/gateways/distributed-lock.gateway";
import { LockNotAcquiredError } from "@/shared/core/errors/common-errors";
import { type Either, left, right } from "@/shared/core/logic/either";
import { RedisService } from "./redis.service";
import {
  assertNonNegativeInteger,
  assertPositiveInteger,
} from "./redis-key-utils";

/** Lock keys live apart from cache keys: `${keyPrefix}lock:{key}`. */
const LOCK_NAMESPACE = "lock:";

const INITIAL_BACKOFF_MS = 25;
const MAX_BACKOFF_MS = 250;

/**
 * Compare-and-delete: only the owner (same token) releases the lock. A lock
 * that expired and was acquired by someone else is left alone.
 */
const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

/** Full jitter on the upper half: `[delay / 2, delay)`. */
const jittered = (delayMs: number) =>
  delayMs / 2 + Math.random() * (delayMs / 2);

/**
 * `DistributedLockGateway` on a single Redis/Valkey node (T3.07): `SET NX PX`
 * with a random token, release by Lua compare-and-delete. No Redlock and no
 * TTL renewal: `fn` must finish within `ttlMs`.
 */
@Injectable()
export class RedisDistributedLock extends DistributedLockGateway {
  constructor(private readonly redis: RedisService) {
    super();
  }

  async withLock<T>(
    key: string,
    { ttlMs, waitMs = 0 }: LockOptions,
    fn: () => Promise<T>
  ): Promise<Either<LockNotAcquiredError, T>> {
    assertPositiveInteger("ttlMs", ttlMs);
    assertNonNegativeInteger("waitMs", waitMs);
    const lockKey = `${LOCK_NAMESPACE}${key}`;
    const token = randomUUID();

    if (!(await this.acquire(lockKey, token, ttlMs, waitMs))) {
      return left(new LockNotAcquiredError());
    }
    try {
      return right(await fn());
    } finally {
      await this.release(lockKey, token);
    }
  }

  private async acquire(
    lockKey: string,
    token: string,
    ttlMs: number,
    waitMs: number
  ): Promise<boolean> {
    const deadline = Date.now() + waitMs;
    let backoffMs = INITIAL_BACKOFF_MS;
    for (;;) {
      // biome-ignore lint/performance/noAwaitInLoops: each retry waits for the previous attempt and its backoff.
      if (await this.tryAcquire(lockKey, token, ttlMs)) {
        return true;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return false;
      }
      await sleep(Math.min(remainingMs, jittered(backoffMs)));
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
    }
  }

  private async tryAcquire(
    lockKey: string,
    token: string,
    ttlMs: number
  ): Promise<boolean> {
    const reply = await this.redis.client.set(
      lockKey,
      token,
      "PX",
      ttlMs,
      "NX"
    );
    return reply === "OK";
  }

  /**
   * A failed release never masks the outcome of `fn`: the lock still expires
   * by its TTL (the failing command shows in the Redis traces, T3.08b).
   */
  private async release(lockKey: string, token: string): Promise<void> {
    try {
      await this.redis.client.eval(RELEASE_SCRIPT, 1, lockKey, token);
    } catch {
      // Expires by TTL; see the method doc.
    }
  }
}
