import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { AppAbility } from "@/shared/application/auth/app-ability";

/** The active organization, of which the user is a member. */
export interface CurrentTenantContext {
  /** What the user may do in it; the controller hands it to the use case. */
  readonly ability: AppAbility;
  readonly organizationId: string;
}

const tenants = new WeakMap<object, CurrentTenantContext>();

/** Only `TenantContextGuard` calls it, after it confirmed the membership. */
export const setCurrentTenant = (
  request: object,
  tenant: CurrentTenantContext
): void => {
  tenants.set(request, tenant);
};

/**
 * The tenant `TenantContextGuard` left for the request.
 * @throws Error (so `500`) when the request named no organization: the route
 * needs `:orgId`, or its clients must send `X-Organization-Id`.
 */
export const currentTenantOf = (
  _data: unknown,
  context: ExecutionContext
): CurrentTenantContext => {
  const tenant = tenants.get(context.switchToHttp().getRequest<object>());
  if (tenant === undefined) {
    throw new Error(
      `@CurrentTenant() or @CheckPolicies() on ${context.getClass().name}.${context.getHandler().name}, but the request has no organization: use :orgId or X-Organization-Id, and no @Public()`
    );
  }
  return tenant;
};

/** Controller parameter with the `CurrentTenantContext` of the request. */
export const CurrentTenant = createParamDecorator(currentTenantOf);
