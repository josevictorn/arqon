import { createParamDecorator, type ExecutionContext } from "@nestjs/common";

/** The logged-in user, from the verified access token. */
export interface AuthenticatedUser {
  /** Whether the session was authenticated with a second factor. */
  readonly mfa: boolean;
  readonly sessionId: string;
  readonly userId: string;
}

const users = new WeakMap<object, AuthenticatedUser>();

/** Only `JwtAuthGuard` calls it, after it accepted the token. */
export const setAuthenticatedUser = (
  request: object,
  user: AuthenticatedUser
): void => {
  users.set(request, user);
};

/**
 * The user `JwtAuthGuard` left for the request.
 * @throws Error (a programming error, so `500`) on a `@Public()` route.
 */
export const currentUserOf = (
  _data: unknown,
  context: ExecutionContext
): AuthenticatedUser => {
  const user = users.get(context.switchToHttp().getRequest<object>());
  if (user === undefined) {
    throw new Error(
      `@CurrentUser() on ${context.getClass().name}.${context.getHandler().name}, which has no logged-in user: remove @Public()`
    );
  }
  return user;
};

/** Controller parameter with the `AuthenticatedUser` of the request. */
export const CurrentUser = createParamDecorator(currentUserOf);
