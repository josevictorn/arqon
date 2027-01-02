import { Injectable } from "@nestjs/common";
import { PermissionCacheInvalidationPort } from "@/shared/application/auth/permission-cache-invalidation.port";
import { CacheGateway } from "@/shared/application/gateways/cache.gateway";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import {
  MEMBER_AUTHORIZATION_TTL_SECONDS,
  permissionCacheVersionKey,
} from "./member-authorization.cache";

/**
 * Longer than an entry plus the lookup that wrote it: if the version expired
 * first, an entry written without a version would be valid again.
 */
export const PERMISSION_CACHE_VERSION_TTL_SECONDS =
  2 * MEMBER_AUTHORIZATION_TTL_SECONDS;

/** `PermissionCacheInvalidationPort` on Redis: a new version (ADR-0046). */
@Injectable()
export class RedisPermissionCacheInvalidation extends PermissionCacheInvalidationPort {
  constructor(private readonly cache: CacheGateway) {
    super();
  }

  async invalidateOrganization(organizationId: string): Promise<void> {
    await this.cache.set(
      permissionCacheVersionKey(organizationId),
      UniqueEntityID.create().toString(),
      { ttlSeconds: PERMISSION_CACHE_VERSION_TTL_SECONDS }
    );
  }
}
