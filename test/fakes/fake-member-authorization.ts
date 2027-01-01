import {
  type MemberAuthorizationContext,
  MemberAuthorizationPort,
  type MemberKey,
  memberAuthorizationCacheKey,
} from "@/shared/application/auth/member-authorization.port";

type Member = MemberKey & Partial<Omit<MemberAuthorizationContext, "isMember">>;

const NON_MEMBER: MemberAuthorizationContext = {
  isMember: false,
  isSystemOwner: false,
  rawRules: [],
  requireMfa: false,
};

/**
 * `MemberAuthorizationPort` in memory (T5.06b): nobody is a member until
 * `addMember`. `calls` tells a cache hit from a miss. Behaviour proved by
 * `test/contracts/member-authorization.contract.ts`.
 */
export class FakeMemberAuthorization extends MemberAuthorizationPort {
  /** Every key asked for, in order. */
  readonly calls: MemberKey[] = [];
  private readonly members = new Map<string, MemberAuthorizationContext>();

  /** Adds the member, or replaces its authorization. */
  addMember({ organizationId, userId, ...authorization }: Member): void {
    this.members.set(memberAuthorizationCacheKey({ organizationId, userId }), {
      ...NON_MEMBER,
      ...authorization,
      isMember: true,
    });
  }

  removeMember(key: MemberKey): void {
    this.members.delete(memberAuthorizationCacheKey(key));
  }

  getContext(key: MemberKey): Promise<MemberAuthorizationContext> {
    this.calls.push(key);
    return Promise.resolve(
      this.members.get(memberAuthorizationCacheKey(key)) ?? NON_MEMBER
    );
  }
}
