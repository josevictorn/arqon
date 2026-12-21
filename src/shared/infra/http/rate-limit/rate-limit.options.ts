import type {
  ThrottlerModuleOptions,
  ThrottlerStorage,
} from "@nestjs/throttler";
import type { RequestContextPort } from "@/shared/application/context/request-context.port";
import type { OrganizationRateLimitPolicy } from "@/shared/application/rate-limit/organization-rate-limit.policy";
import type { EnvService } from "@/shared/infra/config/env.service";
import {
  DEFAULT_THROTTLER,
  ORGANIZATION_THROTTLER,
} from "./rate-limit.decorator";

/** `rate_limit_rpm` is per minute (ADR-0018). */
export const ORGANIZATION_WINDOW_MS = 60_000;

export interface RateLimitOptionsDeps {
  readonly env: EnvService;
  readonly policy: OrganizationRateLimitPolicy;
  readonly requestContext: RequestContextPort;
  readonly storage: ThrottlerStorage;
}

const tenantIdOf = (requestContext: RequestContextPort): string | null =>
  requestContext.current()?.tenantId ?? null;

/**
 * Two limits, checked on every request:
 * - `default`: `RATE_LIMIT_DEFAULT_LIMIT` per `RATE_LIMIT_DEFAULT_TTL_MS`,
 *   per route and user (or IP); `@RateLimit` replaces it on a route;
 * - `organization`: `OrganizationRateLimitPolicy.getRpm(tenantId)` per minute,
 *   all routes of the tenant together; only when the request has a tenant.
 * Going over a limit blocks for one whole window (`blockDuration` = `ttl`,
 * as `@nestjs/throttler` does). Headers are set by `RateLimitGuard`.
 */
export const buildRateLimitOptions = ({
  env,
  policy,
  requestContext,
  storage,
}: RateLimitOptionsDeps): ThrottlerModuleOptions => ({
  setHeaders: false,
  storage,
  throttlers: [
    {
      limit: env.get("RATE_LIMIT_DEFAULT_LIMIT"),
      name: DEFAULT_THROTTLER,
      ttl: env.get("RATE_LIMIT_DEFAULT_TTL_MS"),
    },
    {
      limit: () => {
        const tenantId = tenantIdOf(requestContext);
        if (tenantId === null) {
          // `skipIf` runs first: reaching here is a programming error.
          throw new Error("The organization rate limit ran without a tenant.");
        }
        return policy.getRpm(tenantId);
      },
      name: ORGANIZATION_THROTTLER,
      skipIf: () => tenantIdOf(requestContext) === null,
      ttl: ORGANIZATION_WINDOW_MS,
    },
  ],
});
