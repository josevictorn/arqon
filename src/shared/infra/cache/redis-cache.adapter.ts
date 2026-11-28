import { Injectable } from "@nestjs/common";
import {
  CacheGateway,
  type CacheSetOptions,
} from "@/shared/application/gateways/cache.gateway";
import { RedisService } from "./redis.service";
import { assertPositiveInteger, prefixMatchPattern } from "./redis-key-utils";

/** Keys per `SCAN` page (a hint to the server) and per `UNLINK` batch. */
export const SCAN_COUNT = 100;

/** `CacheGateway` on Redis/Valkey: JSON values, mandatory TTL (T3.07). */
@Injectable()
export class RedisCacheAdapter extends CacheGateway {
  constructor(private readonly redis: RedisService) {
    super();
  }

  async get<T>(key: string): Promise<T | null> {
    const raw = await this.redis.client.get(key);
    return raw === null ? null : (JSON.parse(raw) as T);
  }

  async set<T>(
    key: string,
    value: T,
    { ttlSeconds }: CacheSetOptions
  ): Promise<void> {
    assertPositiveInteger("ttlSeconds", ttlSeconds);
    // `JSON.stringify` returns `undefined` for `undefined`, functions and symbols.
    const json: string | undefined = JSON.stringify(value);
    if (json === undefined) {
      throw new TypeError(`Cache value of "${key}" is not JSON serializable.`);
    }
    await this.redis.client.set(key, json, "EX", ttlSeconds);
  }

  async delete(key: string): Promise<void> {
    await this.redis.client.unlink(key);
  }

  /**
   * `SCAN` + `UNLINK` page by page, never `KEYS`. The `MATCH` pattern carries
   * the `keyPrefix` by hand and the returned keys lose it before `UNLINK`,
   * which adds it back.
   *
   * @throws RangeError on an empty prefix (it would wipe the whole namespace).
   */
  async deleteByPrefix(prefix: string): Promise<void> {
    if (prefix.length === 0) {
      throw new RangeError("deleteByPrefix needs a non-empty prefix.");
    }
    const { client, keyPrefix } = this.redis;
    const pattern = prefixMatchPattern(`${keyPrefix}${prefix}`);
    let cursor = "0";
    do {
      // biome-ignore lint/performance/noAwaitInLoops: each SCAN page needs the cursor of the previous one.
      const [next, keys] = await client.scan(
        cursor,
        "MATCH",
        pattern,
        "COUNT",
        SCAN_COUNT
      );
      if (keys.length > 0) {
        await client.unlink(...keys.map((key) => key.slice(keyPrefix.length)));
      }
      cursor = next;
    } while (cursor !== "0");
  }
}
