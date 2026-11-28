import type { LockNotAcquiredError } from "@/shared/core/errors/common-errors";
import type { Either } from "@/shared/core/logic/either";

export interface LockOptions {
  /**
   * Lock lifetime in ms (positive integer). The lock is not renewed: `fn`
   * must finish within it, or another caller may acquire the key meanwhile.
   */
  readonly ttlMs: number;
  /** How long to keep retrying a held lock, in ms. Default `0` (no wait). */
  readonly waitMs?: number;
}

/**
 * Mutual exclusion across processes (T3.07): `fn` runs only while this caller
 * holds the lock on `key`, and the lock is released when `fn` settles.
 */
export abstract class DistributedLockGateway {
  /**
   * Runs `fn` holding the lock on `key`.
   * - `Left(LockNotAcquiredError)`: still held by another owner after `waitMs`;
   *   `fn` did not run;
   * - `Right(result)`: `fn` ran and its result is returned;
   * - `fn` throws: the lock is released and the exception propagates.
   *
   * @throws RangeError when `ttlMs` or `waitMs` is invalid.
   */
  abstract withLock<T>(
    key: string,
    options: LockOptions,
    fn: () => Promise<T>
  ): Promise<Either<LockNotAcquiredError, T>>;
}
