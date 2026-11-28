import { Global, Module } from "@nestjs/common";
import { CacheGateway } from "@/shared/application/gateways/cache.gateway";
import { DistributedLockGateway } from "@/shared/application/gateways/distributed-lock.gateway";
import { RedisService } from "./redis.service";
import { RedisCacheAdapter } from "./redis-cache.adapter";
import { RedisDistributedLock } from "./redis-distributed-lock";

/**
 * Redis/Valkey (T3.07): one connection (`RedisService`) behind the
 * `CacheGateway` and `DistributedLockGateway` ports. Needs `EnvModule`.
 */
@Global()
@Module({
  exports: [RedisService, CacheGateway, DistributedLockGateway],
  providers: [
    RedisService,
    { provide: CacheGateway, useClass: RedisCacheAdapter },
    { provide: DistributedLockGateway, useClass: RedisDistributedLock },
  ],
})
export class RedisModule {}
