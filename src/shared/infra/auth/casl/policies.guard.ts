import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AppAbility } from "@/shared/application/auth/app-ability";
import { NotAllowedError } from "@/shared/core/errors/common-errors";
import { left } from "@/shared/core/logic/either";
import { currentTenantOf } from "@/shared/infra/auth/current-tenant.decorator";
import { unwrapOrThrow } from "@/shared/infra/http/errors/unwrap-or-throw";

export const POLICIES_METADATA = "auth:policies";

/** Whether the member may try the action of the route. */
export type PolicyHandler = (ability: AppAbility) => boolean;

/**
 * Guard of the routes with `@CheckPolicies()` (T5.06c, ADR-0042), after the
 * global ones. Every policy must pass, those of the controller and those of
 * the method. A request without a tenant is a programming error (`500`).
 */
@Injectable()
export class PoliciesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const { ability } = currentTenantOf(undefined, context);
    const policies = this.reflector.getAllAndMerge<PolicyHandler[]>(
      POLICIES_METADATA,
      [context.getClass(), context.getHandler()]
    );
    if (policies.length === 0) {
      throw new Error(
        `PoliciesGuard on ${context.getClass().name}.${context.getHandler().name} without a policy: use @CheckPolicies()`
      );
    }
    return policies.every((policy) => policy(ability))
      ? true
      : unwrapOrThrow<never>(left(new NotAllowedError()));
  }
}
