import {
  applyDecorators,
  type ExecutionContext,
  SetMetadata,
} from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import { ApiSecurity } from "@nestjs/swagger";

export const IS_PUBLIC_METADATA = "auth:public";

/**
 * The route (or every route of the controller) works without login. The only
 * way to open a route: `JwtAuthGuard` protects all the others (ADR-0042). In
 * the OpenAPI document, the empty requirement means "no credentials needed".
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(IS_PUBLIC_METADATA, true), ApiSecurity({}));

/** Whether the handler, or else its controller, has `@Public()`. */
export const isPublicRoute = (
  reflector: Reflector,
  context: ExecutionContext
): boolean =>
  reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_METADATA, [
    context.getHandler(),
    context.getClass(),
  ]) === true;
