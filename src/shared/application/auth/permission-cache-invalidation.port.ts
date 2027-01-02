/**
 * Makes `TenantContextGuard` forget the cached permissions of an organization
 * (T5.06d, ADR-0046). `tenancy` calls it when a membership, a role or
 * `requireMfa` changes, always **after** the commit: before it, a request
 * could still read the old state and cache it as current. A subscriber runs
 * inside the transaction of its delivery, so it emits an Integration Event and
 * another consumer calls this port.
 */
export abstract class PermissionCacheInvalidationPort {
  /**
   * Applies to every member of the organization, and to lookups already in
   * progress. Idempotent. Rejects when the store is unavailable: the old
   * permissions may then last until their TTL.
   */
  abstract invalidateOrganization(organizationId: string): Promise<void>;
}
