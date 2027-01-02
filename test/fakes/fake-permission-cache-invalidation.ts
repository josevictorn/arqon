import { PermissionCacheInvalidationPort } from "@/shared/application/auth/permission-cache-invalidation.port";

/**
 * `PermissionCacheInvalidationPort` in memory (T5.06d): `invalidated` lists the
 * organizations, in lower case and in order. Behaviour proved by
 * `test/contracts/permission-cache-invalidation.contract.ts`.
 */
export class FakePermissionCacheInvalidation extends PermissionCacheInvalidationPort {
  readonly invalidated: string[] = [];

  invalidateOrganization(organizationId: string): Promise<void> {
    this.invalidated.push(organizationId.toLowerCase());
    return Promise.resolve();
  }
}
