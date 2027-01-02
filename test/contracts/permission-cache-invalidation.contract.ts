import { beforeEach, describe, expect, it } from "vitest";
import type { PermissionCacheInvalidationPort } from "@/shared/application/auth/permission-cache-invalidation.port";
import { fakeUuidV7 } from "@/test/factories/fake-ids";

export interface PermissionCacheInvalidationContractSetup {
  readonly invalidation: PermissionCacheInvalidationPort;
  /** Any value that changes on each invalidation of the (lower case) id. */
  readonly stateOf: (organizationId: string) => Promise<unknown>;
}

/**
 * Shared behaviour of every `PermissionCacheInvalidationPort` (T5.06d): runs
 * against `RedisPermissionCacheInvalidation` (int) and the fake (unit).
 */
export const describePermissionCacheInvalidationContract = (
  name: string,
  setup: () => PermissionCacheInvalidationContractSetup
): void => {
  describe(`${name} — PermissionCacheInvalidationPort contract`, () => {
    let context: PermissionCacheInvalidationContractSetup;

    beforeEach(() => {
      context = setup();
    });

    it("invalidates only the given organization, every time", async () => {
      const { invalidation, stateOf } = context;
      const organizationId = fakeUuidV7();
      const other = fakeUuidV7();
      const initial = await stateOf(organizationId);
      const initialOther = await stateOf(other);

      await invalidation.invalidateOrganization(organizationId);
      const first = await stateOf(organizationId);
      await invalidation.invalidateOrganization(organizationId);
      const second = await stateOf(organizationId);

      expect(new Set([initial, first, second]).size).toBe(3);
      await expect(stateOf(other)).resolves.toBe(initialOther);
    });

    it("treats an upper case id as the same organization", async () => {
      const { invalidation, stateOf } = context;
      const organizationId = fakeUuidV7();
      const initial = await stateOf(organizationId);

      await invalidation.invalidateOrganization(organizationId.toUpperCase());

      await expect(stateOf(organizationId)).resolves.not.toBe(initial);
    });
  });
};
