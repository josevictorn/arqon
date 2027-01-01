import { describe, expect, it } from "vitest";
import { describeMemberAuthorizationContract } from "@/test/contracts/member-authorization.contract";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { FakeMemberAuthorization } from "./fake-member-authorization";

describeMemberAuthorizationContract("FakeMemberAuthorization", () => {
  const members = new FakeMemberAuthorization();
  return {
    addMember: (key) => Promise.resolve(members.addMember(key)),
    members,
    removeMember: (key) => Promise.resolve(members.removeMember(key)),
  };
});

describe("FakeMemberAuthorization", () => {
  it("returns what the test configured and records the calls", async () => {
    const members = new FakeMemberAuthorization();
    const key = { organizationId: fakeUuidV7(), userId: fakeUuidV7() };
    members.addMember({ ...key, requireMfa: true });

    await expect(members.getContext(key)).resolves.toEqual({
      isMember: true,
      isSystemOwner: false,
      rawRules: [],
      requireMfa: true,
    });
    expect(members.calls).toEqual([key]);
  });
});
