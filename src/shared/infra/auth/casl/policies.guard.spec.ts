import { createMongoAbility } from "@casl/ability";
import type { ExecutionContext, Type } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import type { AppAbility } from "@/shared/application/auth/app-ability";
import { setCurrentTenant } from "@/shared/infra/auth/current-tenant.decorator";
import { DomainErrorHttpException } from "@/shared/infra/http/errors/domain-error-http.exception";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { CheckPolicies } from "./check-policies.decorator";
import { PoliciesGuard } from "./policies.guard";

@CheckPolicies((ability) => ability.can("read", "Invite"))
class InvitesController {
  list(): void {
    /* only its metadata matters */
  }

  @CheckPolicies(
    (ability) => ability.can("update", "Invite"),
    (ability) => ability.can("delete", "Invite")
  )
  replace(): void {
    /* only its metadata matters */
  }
}

class BareController {
  list(): void {
    /* only its metadata matters */
  }
}

describe("PoliciesGuard", () => {
  const guard = new PoliciesGuard(new Reflector());

  const contextOf = (
    controller: Type,
    handler: () => void,
    actions?: string[]
  ): ExecutionContext => {
    const request = {};
    if (actions !== undefined) {
      setCurrentTenant(request, {
        ability: createMongoAbility<AppAbility>(
          actions.map((action) => ({ action, subject: "Invite" }))
        ),
        organizationId: fakeUuidV7(),
      });
    }
    return {
      getClass: () => controller,
      getHandler: () => handler,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  };

  const { list, replace } = InvitesController.prototype;

  it("lets the member through when every policy passes", () => {
    expect(
      guard.canActivate(contextOf(InvitesController, list, ["read"]))
    ).toBe(true);
    expect(
      guard.canActivate(
        contextOf(InvitesController, replace, ["read", "update", "delete"])
      )
    ).toBe(true);
  });

  it.each([
    ["the controller", ["update", "delete"]],
    ["the first of the method", ["read", "delete"]],
    ["the last of the method", ["read", "update"]],
    ["all of them", []],
  ])("denies when the policy of %s fails", (_case, actions) => {
    const context = contextOf(InvitesController, replace, actions);

    let error: unknown;
    try {
      guard.canActivate(context);
    } catch (reason) {
      error = reason;
    }
    expect(error).toBeInstanceOf(DomainErrorHttpException);
    expect((error as DomainErrorHttpException).domainError).toMatchObject({
      code: "COMMON.NOT_ALLOWED",
      httpStatus: 403,
    });
  });

  it("fails when the request has no tenant", () => {
    expect(() => guard.canActivate(contextOf(InvitesController, list))).toThrow(
      "@CheckPolicies() on InvitesController.list"
    );
  });

  it("fails when it is used without a policy", () => {
    const context = contextOf(BareController, BareController.prototype.list, [
      "manage",
    ]);

    expect(() => guard.canActivate(context)).toThrow("without a policy");
  });
});
