import type { RawPermissionRule } from "./raw-permission-rule";

export interface MemberKey {
  readonly organizationId: string;
  readonly userId: string;
}

/** What a user may do in an organization (`tenancy/spec.md` §4.1). Plain JSON. */
export interface MemberAuthorizationContext {
  readonly isMember: boolean;
  readonly isSystemOwner: boolean;
  /** Union of the rules of every role of the member. */
  readonly rawRules: readonly RawPermissionRule[];
  /** The organization only accepts sessions with a second factor (INV-06). */
  readonly requireMfa: boolean;
}

/**
 * Cache key of a `MemberAuthorizationContext` (`tenancy/spec.md` §5.2). Only
 * `TenantContextGuard` writes it; `tenancy` deletes it when a membership, a
 * role or `requireMfa` changes. Both build it here: a UUID is case
 * insensitive, so the ids go in lower case, or the deletion would miss.
 */
export const memberAuthorizationCacheKey = ({
  organizationId,
  userId,
}: MemberKey): string =>
  `permissions:org:${organizationId}:user:${userId}`.toLowerCase();

/**
 * Source of truth of memberships for `TenantContextGuard` (ADR-0042), read on
 * a cache miss. `tenancy` implements it (T8.06); until then every user is a
 * non-member.
 */
export abstract class MemberAuthorizationPort {
  /**
   * `isMember: false` both for a non-member and for an organization that does
   * not exist. Rejects when the store is unavailable: the caller must deny.
   */
  abstract getContext(key: MemberKey): Promise<MemberAuthorizationContext>;
}
