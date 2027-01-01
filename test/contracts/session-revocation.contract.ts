import { beforeEach, describe, expect, it } from "vitest";
import type { SessionRevocationPort } from "@/shared/application/auth/session-revocation.port";
import { fakeUuidV7 } from "@/test/factories/fake-ids";

export interface SessionRevocationContractSetup {
  /** Lets the lifetime of an access token pass. */
  readonly expire: () => Promise<void>;
  readonly sessions: SessionRevocationPort;
}

/**
 * Shared behaviour of every `SessionRevocationPort` (T5.06a): runs against the
 * `RedisSessionRevocation` (int) and the `FakeSessionRevocation` (unit).
 */
export const describeSessionRevocationContract = (
  name: string,
  setup: () => SessionRevocationContractSetup
): void => {
  describe(`${name} — SessionRevocationPort contract`, () => {
    let context: SessionRevocationContractSetup;

    beforeEach(() => {
      context = setup();
    });

    it("revokes only the given session", async () => {
      const revoked = fakeUuidV7();
      const other = fakeUuidV7();

      await context.sessions.revoke(revoked);

      await expect(context.sessions.isRevoked(revoked)).resolves.toBe(true);
      await expect(context.sessions.isRevoked(other)).resolves.toBe(false);
    });

    it("accepts a second revocation of the same session", async () => {
      const sessionId = fakeUuidV7();

      await context.sessions.revoke(sessionId);
      await context.sessions.revoke(sessionId);

      await expect(context.sessions.isRevoked(sessionId)).resolves.toBe(true);
    });

    it("forgets the session once its access tokens have expired", async () => {
      const sessionId = fakeUuidV7();
      await context.sessions.revoke(sessionId);

      await context.expire();

      await expect(context.sessions.isRevoked(sessionId)).resolves.toBe(false);
    });
  });
};
