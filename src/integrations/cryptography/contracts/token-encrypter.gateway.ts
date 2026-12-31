import type { Either } from "@/shared/core/logic/either";

/** Claims of the access token that the application reads (ADR-0015). */
export interface AccessTokenPayload {
  /** Whether the session was authenticated with a second factor. */
  readonly mfa: boolean;
  /** Session id (UUIDv7). */
  readonly sid: string;
  /** User id (UUIDv7). */
  readonly sub: string;
}

export interface EncryptedAccessToken {
  readonly accessToken: string;
  /** Lifetime of the token, in seconds. */
  readonly expiresIn: number;
}

/** Closed list, so the error can never carry the token. */
export type InvalidAccessTokenReason = "expired" | "invalid";

/**
 * The access token cannot be trusted. Not a `DomainError`: the caller answers
 * the same `401` whatever the reason, which is for logs only.
 */
export class InvalidAccessTokenError {
  readonly reason: InvalidAccessTokenReason;

  constructor(reason: InvalidAccessTokenReason) {
    this.reason = reason;
  }
}

/** Issues and verifies the short-lived access token (T5.01b, ADR-0015). */
export abstract class TokenEncrypterGateway {
  abstract encrypt(payload: AccessTokenPayload): Promise<EncryptedAccessToken>;

  /** The payload given to `encrypt`, if the token is authentic and current. */
  abstract decrypt(
    token: string
  ): Promise<Either<InvalidAccessTokenError, AccessTokenPayload>>;
}
