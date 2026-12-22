import {
  CacheGateway,
  type CacheSetOptions,
} from "@/shared/application/gateways/cache.gateway";
import { assertPositiveInteger } from "@/shared/infra/cache/redis-key-utils";
import { settle } from "@/test/support/settle";
import type { Clock } from "./fake-clock";

interface Entry {
  readonly expiresAt: number;
  readonly json: string;
}

/**
 * `CacheGateway` in memory (T3.11), with the semantics of the
 * `RedisCacheAdapter` proved by `test/contracts/cache-gateway.contract.ts`:
 * values round-trip through JSON (a `Date` comes back as a string), every
 * `set` needs a positive integer TTL, expiry follows the injected clock and
 * `deleteByPrefix` matches the prefix literally.
 */
export class FakeCacheGateway extends CacheGateway {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: Clock = Date.now) {
    super();
  }

  /** Live (not expired) logical keys, sorted: for assertions. */
  keys(): string[] {
    return [...this.entries.keys()]
      .filter((key) => this.live(key) !== undefined)
      .sort();
  }

  get<T>(key: string): Promise<T | null> {
    return settle(() => {
      const entry = this.live(key);
      return entry === undefined ? null : (JSON.parse(entry.json) as T);
    });
  }

  set<T>(
    key: string,
    value: T,
    { ttlSeconds }: CacheSetOptions
  ): Promise<void> {
    return settle(() => {
      assertPositiveInteger("ttlSeconds", ttlSeconds);
      const json: string | undefined = JSON.stringify(value);
      if (json === undefined) {
        throw new TypeError(
          `Cache value of "${key}" is not JSON serializable.`
        );
      }
      this.entries.set(key, {
        expiresAt: this.now() + ttlSeconds * 1000,
        json,
      });
    });
  }

  delete(key: string): Promise<void> {
    return settle(() => {
      this.entries.delete(key);
    });
  }

  deleteByPrefix(prefix: string): Promise<void> {
    return settle(() => {
      if (prefix.length === 0) {
        throw new RangeError("deleteByPrefix needs a non-empty prefix.");
      }
      for (const key of [...this.entries.keys()]) {
        if (key.startsWith(prefix)) {
          this.entries.delete(key);
        }
      }
    });
  }

  private live(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (entry !== undefined && entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return;
    }
    return entry;
  }
}
