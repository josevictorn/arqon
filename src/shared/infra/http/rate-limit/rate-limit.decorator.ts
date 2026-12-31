import { applyDecorators, SetMetadata } from "@nestjs/common";
import { SkipThrottle, Throttle } from "@nestjs/throttler";
import { assertPositiveInteger } from "@/shared/infra/cache/redis-key-utils";
import {
  type Duration,
  parseDuration,
} from "@/shared/infra/config/parse-duration";

/** Global limit, overridable per route with `@RateLimit`. */
export const DEFAULT_THROTTLER = "default";
/** Per-organization RPM of every tenant request (`OrganizationRateLimitPolicy`). */
export const ORGANIZATION_THROTTLER = "organization";

/**
 * Who a route limit counts: `ip` (public routes, e.g. `/auth/login`) or
 * `user` (the authenticated user, falling back to the IP without one).
 */
export type RateLimitBy = "ip" | "user";

/** `by` of the global limit, when no `@RateLimit` says otherwise. */
export const DEFAULT_RATE_LIMIT_BY: RateLimitBy = "user";

export const RATE_LIMIT_BY_METADATA = "rate-limit:by";

export interface RateLimitOptions {
  readonly by: RateLimitBy;
  /** Requests allowed per window: positive integer. */
  readonly limit: number;
  /** Window: ms or `"30s"`, `"1m"`, `"1h"`. */
  readonly ttl: Duration;
}

/**
 * Replaces the global limit (`RATE_LIMIT_DEFAULT_*`) on a route or controller,
 * e.g. `@RateLimit({ limit: 5, ttl: "1m", by: "ip" })`. The counter is per
 * route and per IP / user, shared by every replica (Redis). Over the limit:
 * `429 COMMON.TOO_MANY_REQUESTS` with `Retry-After`. The per-organization limit
 * of tenant requests still applies on top of it.
 * @throws RangeError at boot when `limit` or `ttl` is not positive.
 */
export const RateLimit = ({
  by,
  limit,
  ttl,
}: RateLimitOptions): MethodDecorator & ClassDecorator => {
  assertPositiveInteger("limit", limit);
  return applyDecorators(
    Throttle({ [DEFAULT_THROTTLER]: { limit, ttl: parseDuration(ttl) } }),
    SetMetadata(RATE_LIMIT_BY_METADATA, by)
  );
};

/**
 * No rate limit at all (global and per organization) on a route or
 * controller. Only for infra probes: `/health/*` and `/metrics`.
 */
export const SkipRateLimit = (): MethodDecorator & ClassDecorator =>
  SkipThrottle({ [DEFAULT_THROTTLER]: true, [ORGANIZATION_THROTTLER]: true });
