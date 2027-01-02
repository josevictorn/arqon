import { Module } from "@nestjs/common";
import { PermissionCacheInvalidationPort } from "@/shared/application/auth/permission-cache-invalidation.port";
import { RedisPermissionCacheInvalidation } from "./redis-permission-cache-invalidation";

/**
 * `PermissionCacheInvalidationPort` for whoever changes memberships and roles
 * (`tenancy`, T8.03), in the API and in the worker. Apart from `AuthModule`,
 * which registers global guards. Needs `RedisModule`.
 */
@Module({
  exports: [PermissionCacheInvalidationPort],
  providers: [
    {
      provide: PermissionCacheInvalidationPort,
      useClass: RedisPermissionCacheInvalidation,
    },
  ],
})
export class PermissionCacheInvalidationModule {}
