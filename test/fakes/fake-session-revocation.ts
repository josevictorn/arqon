import { SessionRevocationPort } from "@/shared/application/auth/session-revocation.port";
import type { Clock } from "./fake-clock";

/** Default lifetime of an access token (`JWT_ACCESS_EXPIRES_IN`). */
export const FAKE_REVOCATION_TTL_MS = 900_000;

/**
 * `SessionRevocationPort` in memory (T5.06a): a revocation lasts 15 minutes of
 * `now`. Behaviour proved by `test/contracts/session-revocation.contract.ts`.
 */
export class FakeSessionRevocation extends SessionRevocationPort {
  private readonly expirations = new Map<string, number>();
  private readonly now: Clock;

  constructor(now: Clock = Date.now) {
    super();
    this.now = now;
  }

  isRevoked(sessionId: string): Promise<boolean> {
    return Promise.resolve(
      this.now() < (this.expirations.get(sessionId) ?? Number.NEGATIVE_INFINITY)
    );
  }

  revoke(sessionId: string): Promise<void> {
    this.expirations.set(sessionId, this.now() + FAKE_REVOCATION_TTL_MS);
    return Promise.resolve();
  }
}
