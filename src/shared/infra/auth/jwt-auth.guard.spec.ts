import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { SessionExpiredOrRevokedError } from "@/shared/application/auth/session-expired-or-revoked.error";
import type { LogContextPort } from "@/shared/application/logging/log-context.port";
import { UnauthenticatedError } from "@/shared/core/errors/common-errors";
import { DomainErrorHttpException } from "@/shared/infra/http/errors/domain-error-http.exception";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { ManualClock } from "@/test/fakes/fake-clock";
import { FakeRequestContext } from "@/test/fakes/fake-request-context";
import { FakeSessionRevocation } from "@/test/fakes/fake-session-revocation";
import { FakeTokenEncrypter } from "@/test/fakes/fake-token-encrypter";
import { currentUserOf } from "./current-user.decorator";
import { JwtAuthGuard } from "./jwt-auth.guard";
import { Public } from "./public.decorator";

const ONE_HOUR_MS = 3_600_000;
const ANONYMOUS = {
  actorId: null,
  actorType: "ANONYMOUS",
  ipAddress: "203.0.113.7",
  userAgent: "vitest",
} as const;

class MixedController {
  locked(): void {
    /* only its metadata matters */
  }

  @Public()
  open(): void {
    /* only its metadata matters */
  }
}

@Public()
class OpenController {
  any(): void {
    /* only its metadata matters */
  }
}

const contextOf = ({
  authorization,
  controller = MixedController,
  handler = MixedController.prototype.locked,
  type = "http",
}: {
  authorization?: string;
  controller?: object;
  handler?: () => void;
  type?: string;
} = {}) => {
  const header = vi.fn();
  const request = { headers: { authorization } };
  const context = {
    getClass: () => controller,
    getHandler: () => handler,
    getType: () => type,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({ header }),
    }),
  } as unknown as ExecutionContext;
  return { context, header };
};

const errorOf = async (attempt: Promise<boolean>): Promise<unknown> => {
  const error = await attempt.then(
    () => undefined,
    (reason: unknown) => reason
  );
  return error instanceof DomainErrorHttpException ? error.domainError : error;
};

describe("JwtAuthGuard", () => {
  let clock: ManualClock;
  let tokens: FakeTokenEncrypter;
  let sessions: FakeSessionRevocation;
  let requestContext: FakeRequestContext;
  let logContext: { set: Mock<LogContextPort["set"]> };
  let guard: JwtAuthGuard;

  const login = async (mfa = false) => {
    const payload = { mfa, sid: fakeUuidV7(), sub: fakeUuidV7() };
    const { accessToken } = await tokens.encrypt(payload);
    return { ...payload, authorization: `Bearer ${accessToken}` };
  };

  beforeEach(() => {
    clock = new ManualClock();
    tokens = new FakeTokenEncrypter(clock.now);
    sessions = new FakeSessionRevocation(clock.now);
    requestContext = new FakeRequestContext({ actor: ANONYMOUS });
    logContext = { set: vi.fn<LogContextPort["set"]>() };
    guard = new JwtAuthGuard(
      new Reflector(),
      tokens,
      sessions,
      requestContext,
      logContext
    );
  });

  it("accepts a valid token and identifies the user, keeping ip and user agent", async () => {
    const { authorization, sid, sub } = await login(true);
    const { context, header } = contextOf({ authorization });

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(requestContext.actor).toEqual({
      ...ANONYMOUS,
      actorId: sub,
      actorType: "USER",
    });
    expect(currentUserOf(undefined, context)).toEqual({
      mfa: true,
      sessionId: sid,
      userId: sub,
    });
    expect(header).not.toHaveBeenCalled();
  });

  it("accepts the scheme in any case", async () => {
    const { authorization } = await login();
    const { context } = contextOf({
      authorization: authorization.replace("Bearer", "bearer"),
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it.each([
    ["no header", undefined, "missing"],
    ["another scheme", "Basic dXNlcjpwYXNz", "missing"],
    ["no token", "Bearer ", "missing"],
    ["two tokens", "Bearer a b", "missing"],
    ["an unknown token", "Bearer nope", "invalid"],
  ])("denies %s", async (_case, authorization, authFailure) => {
    const { context, header } = contextOf(
      authorization === undefined ? {} : { authorization }
    );

    expect(await errorOf(guard.canActivate(context))).toBeInstanceOf(
      UnauthenticatedError
    );
    expect(header).toHaveBeenCalledWith("WWW-Authenticate", "Bearer");
    expect(logContext.set).toHaveBeenCalledWith({ authFailure });
    expect(requestContext.actor).toEqual(ANONYMOUS);
  });

  it("denies an expired token with the same error", async () => {
    const { authorization } = await login();
    clock.advance(ONE_HOUR_MS);
    const { context } = contextOf({ authorization });

    expect(await errorOf(guard.canActivate(context))).toBeInstanceOf(
      UnauthenticatedError
    );
    expect(logContext.set).toHaveBeenCalledWith({ authFailure: "expired" });
  });

  it("denies a revoked session with the error of INV-07", async () => {
    const { authorization, sid } = await login();
    await sessions.revoke(sid);
    const { context, header } = contextOf({ authorization });

    const error = await errorOf(guard.canActivate(context));

    expect(error).toBeInstanceOf(SessionExpiredOrRevokedError);
    expect(error).toMatchObject({
      code: "IAM.SESSION_EXPIRED_OR_REVOKED",
      httpStatus: 401,
    });
    expect(header).toHaveBeenCalledWith("WWW-Authenticate", "Bearer");
    expect(logContext.set).toHaveBeenCalledWith({ authFailure: "revoked" });
    expect(requestContext.actor).toEqual(ANONYMOUS);
  });

  it("fails when the denylist cannot be read", async () => {
    const { authorization } = await login();
    const outage = new Error("redis is down");
    vi.spyOn(sessions, "isRevoked").mockRejectedValue(outage);
    const { context } = contextOf({ authorization });

    await expect(guard.canActivate(context)).rejects.toBe(outage);
    expect(requestContext.actor).toEqual(ANONYMOUS);
  });

  it.each([
    ["method", MixedController, MixedController.prototype.open],
    ["controller", OpenController, OpenController.prototype.any],
  ])(
    "lets a @Public() %s through without a token",
    async (_case, controller, handler) => {
      const { context } = contextOf({ controller, handler });

      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(() => currentUserOf(undefined, context)).toThrow("@CurrentUser()");
    }
  );

  it("ignores what is not HTTP", async () => {
    await expect(
      guard.canActivate(contextOf({ type: "rpc" }).context)
    ).resolves.toBe(true);
  });
});
