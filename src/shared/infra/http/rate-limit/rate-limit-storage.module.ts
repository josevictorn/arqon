import { Module } from "@nestjs/common";
import { RedisThrottlerStorage } from "./redis-throttler.storage";

/**
 * Counters of the rate limit, without the global guard of `RateLimitModule`,
 * for whoever counts something else (`AuthModule`). Needs `RedisModule`.
 */
@Module({
  exports: [RedisThrottlerStorage],
  providers: [RedisThrottlerStorage],
})
export class RateLimitStorageModule {}
