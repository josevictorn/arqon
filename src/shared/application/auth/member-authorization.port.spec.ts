import { describe, expect, it } from "vitest";
import { memberAuthorizationCacheKey } from "./member-authorization.port";

const ORGANIZATION_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b";
const USER_ID = "0190a6b2-3c4d-7e8f-9a0b-abcdefabcdef";
const KEY = `permissions:org:${ORGANIZATION_ID}:user:${USER_ID}`;

describe("memberAuthorizationCacheKey", () => {
  it("builds the key of tenancy/spec.md §5.2", () => {
    expect(
      memberAuthorizationCacheKey({
        organizationId: ORGANIZATION_ID,
        userId: USER_ID,
      })
    ).toBe(KEY);
  });

  it.each([
    [ORGANIZATION_ID.toUpperCase(), USER_ID],
    [ORGANIZATION_ID, USER_ID.toUpperCase()],
  ])(
    "gives the same key to ids in upper case (%s, %s)",
    (organizationId, userId) => {
      expect(memberAuthorizationCacheKey({ organizationId, userId })).toBe(KEY);
    }
  );
});
