import { beforeEach, describe, expect, it } from "vitest";
import type {
  MemberAuthorizationPort,
  MemberKey,
} from "@/shared/application/auth/member-authorization.port";
import { fakeUuidV7 } from "@/test/factories/fake-ids";

export interface MemberAuthorizationContractSetup {
  readonly addMember: (key: MemberKey) => Promise<void>;
  readonly members: MemberAuthorizationPort;
  readonly removeMember: (key: MemberKey) => Promise<void>;
}

/**
 * Shared behaviour of every `MemberAuthorizationPort` with real memberships
 * (T5.06b): runs against the `FakeMemberAuthorization` (unit) and, from T8.06
 * on, against the one of `tenancy`.
 */
export const describeMemberAuthorizationContract = (
  name: string,
  setup: () => MemberAuthorizationContractSetup
): void => {
  describe(`${name} — MemberAuthorizationPort contract`, () => {
    let context: MemberAuthorizationContractSetup;

    beforeEach(() => {
      context = setup();
    });

    it("answers an unknown organization with no access at all", async () => {
      await expect(
        context.members.getContext({
          organizationId: fakeUuidV7(),
          userId: fakeUuidV7(),
        })
      ).resolves.toEqual({
        isMember: false,
        isSystemOwner: false,
        rawRules: [],
        requireMfa: false,
      });
    });

    it("knows a member only by the pair of organization and user", async () => {
      const key = { organizationId: fakeUuidV7(), userId: fakeUuidV7() };
      await context.addMember(key);

      const isMember = async (other: Partial<MemberKey>) =>
        (await context.members.getContext({ ...key, ...other })).isMember;

      expect(await isMember({})).toBe(true);
      expect(await isMember({ userId: fakeUuidV7() })).toBe(false);
      expect(await isMember({ organizationId: fakeUuidV7() })).toBe(false);
    });

    it("forgets a removed member", async () => {
      const key = { organizationId: fakeUuidV7(), userId: fakeUuidV7() };
      await context.addMember(key);
      await context.removeMember(key);

      await expect(context.members.getContext(key)).resolves.toMatchObject({
        isMember: false,
      });
    });
  });
};
