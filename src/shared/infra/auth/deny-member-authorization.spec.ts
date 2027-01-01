import { expect, it } from "vitest";
import { DenyMemberAuthorization } from "./deny-member-authorization";

it("DenyMemberAuthorization knows no member and grants no rule", async () => {
  await expect(new DenyMemberAuthorization().getContext()).resolves.toEqual({
    isMember: false,
    isSystemOwner: false,
    rawRules: [],
    requireMfa: false,
  });
});
