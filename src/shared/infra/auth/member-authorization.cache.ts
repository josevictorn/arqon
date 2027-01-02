import { Injectable } from "@nestjs/common";
import {
  type MemberAuthorizationContext,
  type MemberKey,
  memberAuthorizationCacheKey,
} from "@/shared/application/auth/member-authorization.port";
import { CacheGateway } from "@/shared/application/gateways/cache.gateway";

export const MEMBER_AUTHORIZATION_TTL_SECONDS = 3600;

/**
 * Key of the permission cache version (`tenancy/spec.md` §5.2), in lower case
 * like `memberAuthorizationCacheKey`. Only `RedisPermissionCacheInvalidation`
 * writes it.
 */
export const permissionCacheVersionKey = (organizationId: string): string =>
  `permissions:org:${organizationId}:version`.toLowerCase();

/** `null` until the first invalidation, and after the version expires. */
type PermissionCacheVersion = string | null;

interface CachedMember {
  readonly member: MemberAuthorizationContext;
  readonly version: PermissionCacheVersion;
}

export interface MemberCacheRead {
  /** `null` on a miss, or when the entry is of another version. */
  readonly member: MemberAuthorizationContext | null;
  readonly version: PermissionCacheVersion;
}

/**
 * Cache of `TenantContextGuard`, versioned by organization (T5.06d, ADR-0046).
 * An entry is only valid under the version read **before** asking the
 * `MemberAuthorizationPort`: if the organization is invalidated meanwhile, the
 * late write carries the old version and is ignored.
 */
@Injectable()
export class MemberAuthorizationCache {
  constructor(private readonly cache: CacheGateway) {}

  async read(key: MemberKey): Promise<MemberCacheRead> {
    const [version, cached] = await Promise.all([
      this.cache.get<string>(permissionCacheVersionKey(key.organizationId)),
      this.cache.get<CachedMember>(memberAuthorizationCacheKey(key)),
    ]);
    const isCurrent = cached !== null && cached.version === version;
    return { member: isCurrent ? cached.member : null, version };
  }

  /** `version` is the one `read` returned before the port was asked. */
  async write(key: MemberKey, entry: CachedMember): Promise<void> {
    await this.cache.set(memberAuthorizationCacheKey(key), entry, {
      ttlSeconds: MEMBER_AUTHORIZATION_TTL_SECONDS,
    });
  }
}
