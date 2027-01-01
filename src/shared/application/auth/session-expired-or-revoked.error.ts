import { DomainError } from "@/shared/core/errors/domain-error";

/**
 * The session of the token no longer exists, expired or was revoked (`iam`
 * INV-07). Here and not in `iam` because `JwtAuthGuard` also answers it, and a
 * guard never imports from a module (ADR-0042).
 */
export class SessionExpiredOrRevokedError extends DomainError {
  constructor() {
    super({
      code: "IAM.SESSION_EXPIRED_OR_REVOKED",
      httpStatus: 401,
      i18nKey: "errors.iam.session_expired_or_revoked",
    });
  }
}
