import { Inject, Injectable } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";
import { TooManyRequestsError } from "@/shared/core/errors/common-errors";
import { type Either, left, right } from "@/shared/core/logic/either";
import { sha256 } from "@/shared/infra/http/rate-limit/rate-limit.guard";
import { RedisThrottlerStorage } from "@/shared/infra/http/rate-limit/redis-throttler.storage";

/** First estimate, not measured (ADR-0046). */
export const MEMBER_LOOKUP_LIMIT = 30;
export const MEMBER_LOOKUP_WINDOW_MS = 60_000;
export const MEMBER_LOOKUP_THROTTLER = "member-lookup";

/**
 * Limits how often a user makes `TenantContextGuard` ask the
 * `MemberAuthorizationPort` (T5.06d, ADR-0046), all routes together: the guard
 * refuses before `RateLimitGuard` counts, so random organization ids would
 * reach PostgreSQL without limit. Going over it blocks for one whole window,
 * like the other limits. An error of the storage goes up.
 */
@Injectable()
export class MemberLookupLimiter {
  constructor(
    @Inject(RedisThrottlerStorage) private readonly storage: ThrottlerStorage
  ) {}

  /** Counts one lookup; `Left` when the user may not make it. */
  async consume(
    userId: string
  ): Promise<Either<TooManyRequestsError, undefined>> {
    const { isBlocked, timeToBlockExpire } = await this.storage.increment(
      `${MEMBER_LOOKUP_THROTTLER}:${sha256(userId)}`,
      MEMBER_LOOKUP_WINDOW_MS,
      MEMBER_LOOKUP_LIMIT,
      MEMBER_LOOKUP_WINDOW_MS,
      MEMBER_LOOKUP_THROTTLER
    );
    return isBlocked
      ? left(new TooManyRequestsError(Math.max(1, timeToBlockExpire)))
      : right(undefined);
  }
}
