import { beforeEach, describe, expect, it } from "vitest";
import type { PasswordHasherGateway } from "@/integrations/cryptography/contracts/password-hasher.gateway";

const PASSWORD = "correct horse 1 ção";

/**
 * Shared behaviour of every `PasswordHasherGateway` (T5.01a): runs against the
 * `Argon2Hasher` and the `FakePasswordHasher`, so the fake cannot drift.
 */
export const describePasswordHasherGatewayContract = (
  name: string,
  setup: () => PasswordHasherGateway
): void => {
  describe(`${name} — PasswordHasherGateway contract`, () => {
    let hasher: PasswordHasherGateway;

    beforeEach(() => {
      hasher = setup();
    });

    it("verifies the password that produced the hash, and no other", async () => {
      const hash = await hasher.hash(PASSWORD);

      await expect(hasher.verify(PASSWORD, hash)).resolves.toBe(true);
      await expect(hasher.verify(`${PASSWORD} `, hash)).resolves.toBe(false);
      await expect(hasher.verify("", hash)).resolves.toBe(false);
    });

    it("salts: the same password never hashes to the same text", async () => {
      const first = await hasher.hash(PASSWORD);
      const second = await hasher.hash(PASSWORD);

      expect(first).not.toBe(second);
      expect(first).not.toContain(PASSWORD);
      await expect(hasher.verify(PASSWORD, second)).resolves.toBe(true);
    });

    it.each(["", "garbage", "$argon2id$v=19$m=19456,t=2,p=1$bad"])(
      "returns false for the malformed hash %j",
      async (malformed) => {
        await expect(hasher.verify(PASSWORD, malformed)).resolves.toBe(false);
      }
    );
  });
};
