/**
 * Denylist of revoked sessions (ADR-0042): makes an access token that has not
 * expired yet stop working at once. `JwtAuthGuard` reads it; `iam` writes it
 * on logout, password change and refresh token reuse (T6.03).
 */
export abstract class SessionRevocationPort {
  /**
   * Whether the session was revoked while its access tokens may still be valid.
   * Rejects when the store is unavailable: the caller must deny the access.
   */
  abstract isRevoked(sessionId: string): Promise<boolean>;

  /** Revokes the session for the lifetime of an access token. Idempotent. */
  abstract revoke(sessionId: string): Promise<void>;
}
