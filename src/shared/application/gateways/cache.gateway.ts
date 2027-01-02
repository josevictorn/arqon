export interface CacheSetOptions {
  /** Mandatory: nothing lives in the cache forever. Positive integer. */
  readonly ttlSeconds: number;
}

/**
 * Key-value cache for use cases (T3.07). Keys are logical
 * (`billing:entitlements:{orgId}`); the adapter namespaces them by project
 * (`APP_SLUG`, ADR-0012). Every key is documented in its module spec.
 *
 * Values are stored as JSON and come back as plain JSON: a `Date` returns as
 * an ISO string, so the caller serializes what JSON does not keep.
 */
export abstract class CacheGateway {
  /** The value stored under `key`, or `null` on a miss or after the TTL. */
  abstract get<T>(key: string): Promise<T | null>;

  /**
   * Stores `value` under `key` for `ttlSeconds`, replacing any previous value.
   * @throws RangeError when `ttlSeconds` is not a positive integer.
   */
  abstract set<T>(
    key: string,
    value: T,
    options: CacheSetOptions
  ): Promise<void>;

  /** Removes `key`; a missing key is not an error. */
  abstract delete(key: string): Promise<void>;

  /**
   * Removes every key that starts with `prefix`. Not for `permissions:org:*`:
   * that cache is invalidated by `PermissionCacheInvalidationPort` (ADR-0046).
   */
  abstract deleteByPrefix(prefix: string): Promise<void>;
}
