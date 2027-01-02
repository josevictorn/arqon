import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { RequestContextPort } from "@/shared/application/context/request-context.port";
import { OrganizationRateLimitPolicy } from "@/shared/application/rate-limit/organization-rate-limit.policy";
import { EnvService } from "@/shared/infra/config/env.service";
import { EnvOrganizationRateLimitPolicy } from "./env-organization-rate-limit.policy";
import { RateLimitGuard } from "./rate-limit.guard";
import { buildRateLimitOptions } from "./rate-limit.options";
import { RateLimitStorageModule } from "./rate-limit-storage.module";
import { RedisThrottlerStorage } from "./redis-throttler.storage";

/**
 * Storage and organization policy, visible to the `ThrottlerModule` factory.
 * T7.07 binds `OrganizationRateLimitPolicy` to the `BillingFacade` here.
 */
@Module({
  exports: [OrganizationRateLimitPolicy, RateLimitStorageModule],
  imports: [RateLimitStorageModule],
  providers: [
    {
      provide: OrganizationRateLimitPolicy,
      useClass: EnvOrganizationRateLimitPolicy,
    },
  ],
})
class RateLimitDependenciesModule {}

/**
 * Distributed rate limit (T3.09): `RateLimitGuard` as a global guard, counters
 * in Redis. Needs `EnvModule`, `RequestContextModule`, `LoggingModule` and
 * `RedisModule`. Must stay the last global guard (see `RateLimitGuard`).
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      imports: [RateLimitDependenciesModule],
      inject: [
        EnvService,
        OrganizationRateLimitPolicy,
        RequestContextPort,
        RedisThrottlerStorage,
      ],
      useFactory: (
        env: EnvService,
        policy: OrganizationRateLimitPolicy,
        requestContext: RequestContextPort,
        storage: RedisThrottlerStorage
      ) => buildRateLimitOptions({ env, policy, requestContext, storage }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: RateLimitGuard }],
})
export class RateLimitModule {}
