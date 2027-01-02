import { describePermissionCacheInvalidationContract } from "@/test/contracts/permission-cache-invalidation.contract";
import { FakePermissionCacheInvalidation } from "./fake-permission-cache-invalidation";

describePermissionCacheInvalidationContract(
  "FakePermissionCacheInvalidation",
  () => {
    const invalidation = new FakePermissionCacheInvalidation();
    return {
      invalidation,
      stateOf: (organizationId) =>
        Promise.resolve(
          invalidation.invalidated.filter((id) => id === organizationId).length
        ),
    };
  }
);
