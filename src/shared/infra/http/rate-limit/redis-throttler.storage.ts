import { Injectable } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";
import { RedisService } from "@/shared/infra/cache/redis.service";
import { assertPositiveInteger } from "@/shared/infra/cache/redis-key-utils";

/** Not exported by the package root of `@nestjs/throttler`. */
export type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage["increment"]>
>;

/** Rate limit keys live apart from cache and lock keys. */
const RATE_LIMIT_NAMESPACE = "rate-limit:";
const BLOCK_SUFFIX = ":block";
const MS_PER_SECOND = 1000;

/**
 * Fixed window, atomic: one round trip per request, no race between replicas.
 * KEYS[1] = hits counter, KEYS[2] = block marker.
 * ARGV[1] = window (ms), ARGV[2] = limit, ARGV[3] = block duration (ms).
 * While blocked, nothing is counted. Otherwise `INCR`; the window starts at
 * the first hit (`PEXPIRE` only when the counter has no TTL), so later hits
 * never extend it. Going over the limit blocks for the block duration.
 * Returns `{ totalHits, windowTtlMs, isBlocked (0|1), blockTtlMs }`.
 */
const INCREMENT_SCRIPT = `
local blockTtl = redis.call("PTTL", KEYS[2])
if blockTtl > 0 then
  local hits = tonumber(redis.call("GET", KEYS[1]) or "0")
  return { hits, redis.call("PTTL", KEYS[1]), 1, blockTtl }
end
local hits = redis.call("INCR", KEYS[1])
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
if hits > tonumber(ARGV[2]) then
  redis.call("SET", KEYS[2], "1", "PX", ARGV[3])
  return { hits, ttl, 1, tonumber(ARGV[3]) }
end
return { hits, ttl, 0, 0 }
`;

type ScriptReply = readonly [number, number, number, number];

const REPLY_LENGTH = 4;

const isScriptReply = (reply: unknown): reply is ScriptReply =>
  Array.isArray(reply) &&
  reply.length === REPLY_LENGTH &&
  reply.every((value) => typeof value === "number");

/** Whole seconds left, never negative (the counter may expire while blocked). */
const secondsOf = (ms: number): number =>
  Math.max(0, Math.ceil(ms / MS_PER_SECOND));

/**
 * `ThrottlerStorage` on Redis/Valkey (T3.09): counters shared by every replica,
 * under `${keyPrefix}rate-limit:{key}` (the `RedisService` prefix carries
 * `APP_SLUG`, ADR-0012). The `{key}` hash tag keeps counter and block marker
 * in one slot, so the script also runs on a Redis Cluster.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redis: RedisService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    _throttlerName: string
  ): Promise<ThrottlerStorageRecord> {
    assertPositiveInteger("ttl", ttl);
    assertPositiveInteger("limit", limit);
    assertPositiveInteger("blockDuration", blockDuration);
    const counterKey = `${RATE_LIMIT_NAMESPACE}{${key}}`;

    const reply: unknown = await this.redis.client.eval(
      INCREMENT_SCRIPT,
      2,
      counterKey,
      `${counterKey}${BLOCK_SUFFIX}`,
      ttl,
      limit,
      blockDuration
    );
    if (!isScriptReply(reply)) {
      throw new TypeError("Unexpected reply from the rate limit script.");
    }
    const [totalHits, windowTtlMs, isBlocked, blockTtlMs] = reply;
    return {
      isBlocked: isBlocked === 1,
      timeToBlockExpire: secondsOf(blockTtlMs),
      timeToExpire: secondsOf(windowTtlMs),
      totalHits,
    };
  }
}
