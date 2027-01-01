import { applyDecorators, SetMetadata, UseGuards } from "@nestjs/common";
import {
  POLICIES_METADATA,
  PoliciesGuard,
  type PolicyHandler,
} from "./policies.guard";

/**
 * The permissions a route demands, before its handler runs:
 * `@CheckPolicies((ability) => ability.can("delete", "Invite"))`. Otherwise,
 * `403 COMMON.NOT_ALLOWED`. It only tells who may try: the conditions of the
 * rules are checked by the use case, against the entity. Use it once per
 * method, with every policy: a second one would replace the first.
 */
export const CheckPolicies = (
  ...policies: [PolicyHandler, ...PolicyHandler[]]
): MethodDecorator & ClassDecorator =>
  applyDecorators(
    SetMetadata(POLICIES_METADATA, policies),
    UseGuards(PoliciesGuard)
  );
