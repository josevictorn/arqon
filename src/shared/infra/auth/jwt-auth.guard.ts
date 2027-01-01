import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  type InvalidAccessTokenReason,
  TokenEncrypterGateway,
} from "@/integrations/cryptography/contracts/token-encrypter.gateway";
import { SessionExpiredOrRevokedError } from "@/shared/application/auth/session-expired-or-revoked.error";
import { SessionRevocationPort } from "@/shared/application/auth/session-revocation.port";
import { RequestContextPort } from "@/shared/application/context/request-context.port";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import { UnauthenticatedError } from "@/shared/core/errors/common-errors";
import type { DomainError } from "@/shared/core/errors/domain-error";
import { left } from "@/shared/core/logic/either";
import { unwrapOrThrow } from "@/shared/infra/http/errors/unwrap-or-throw";
import { setAuthenticatedUser } from "./current-user.decorator";
import { IS_PUBLIC_METADATA } from "./public.decorator";

export const WWW_AUTHENTICATE_HEADER = "WWW-Authenticate";

/** Only for the canonical log line; the response never tells it. */
export type AuthFailure = InvalidAccessTokenReason | "missing" | "revoked";

/** The scheme is case-insensitive (RFC 9110 §11.1). */
const BEARER_CREDENTIALS = /^Bearer +(?<token>\S+)$/iu;

/**
 * First global guard (T5.06a, ADR-0042): every route needs a valid access
 * token of a session that was not revoked, except with `@Public()`. The user
 * goes to the `RequestContext` (logs, events, rate limit) and to
 * `@CurrentUser()`. An error while reading the denylist goes up as a `500`:
 * it never lets the request through.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenEncrypterGateway,
    private readonly sessions: SessionRevocationPort,
    private readonly requestContext: RequestContextPort,
    private readonly logContext: LogContextPort
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Event consumers and jobs have no caller to authenticate.
    if (context.getType() !== "http" || this.isPublic(context)) {
      return true;
    }
    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();

    const token = BEARER_CREDENTIALS.exec(request.headers.authorization ?? "")
      ?.groups?.token;
    if (token === undefined) {
      return this.deny(reply, "missing", new UnauthenticatedError());
    }
    const decrypted = await this.tokens.decrypt(token);
    if (decrypted.isLeft()) {
      return this.deny(
        reply,
        decrypted.value.reason,
        new UnauthenticatedError()
      );
    }
    const { mfa, sid, sub } = decrypted.value;
    if (await this.sessions.isRevoked(sid)) {
      return this.deny(reply, "revoked", new SessionExpiredOrRevokedError());
    }

    this.requestContext.setActor({
      ...this.requestContext.actor,
      actorId: sub,
      actorType: "USER",
    });
    setAuthenticatedUser(request, { mfa, sessionId: sid, userId: sub });
    return true;
  }

  private isPublic(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean | undefined>(
        IS_PUBLIC_METADATA,
        [context.getHandler(), context.getClass()]
      ) === true
    );
  }

  private deny(
    reply: FastifyReply,
    authFailure: AuthFailure,
    error: DomainError
  ): never {
    this.logContext.set({ authFailure });
    reply.header(WWW_AUTHENTICATE_HEADER, "Bearer");
    return unwrapOrThrow<never>(left(error));
  }
}
