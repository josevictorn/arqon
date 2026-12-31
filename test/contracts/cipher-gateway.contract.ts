import { beforeEach, describe, expect, it } from "vitest";
import {
  CipherDecryptionError,
  type CipherGateway,
} from "@/integrations/cryptography/contracts/cipher.gateway";

const SECRET = "JBSWY3DPEHPK3PXP";

/** The error of decrypting `payload`, or `undefined`. */
const decryptionError = (cipher: CipherGateway, payload: string): unknown => {
  try {
    cipher.decrypt(payload);
  } catch (error) {
    return error;
  }
};

/**
 * Shared behaviour of every `CipherGateway` (T5.01a): runs against the
 * `AesGcmCipher` and the `FakeCipher`, so the fake cannot drift.
 */
export const describeCipherGatewayContract = (
  name: string,
  setup: () => CipherGateway
): void => {
  describe(`${name} — CipherGateway contract`, () => {
    let cipher: CipherGateway;

    beforeEach(() => {
      cipher = setup();
    });

    it.each([SECRET, "", "ção 🔐"])("round-trips %j", (plain) => {
      expect(cipher.decrypt(cipher.encrypt(plain))).toBe(plain);
    });

    it("encrypts the same text to different payloads, both readable", () => {
      const first = cipher.encrypt(SECRET);
      const second = cipher.encrypt(SECRET);

      expect(first).not.toBe(second);
      expect(first).not.toContain(SECRET);
      expect(cipher.decrypt(first)).toBe(SECRET);
      expect(cipher.decrypt(second)).toBe(SECRET);
    });

    it("rejects a payload with any single character changed", () => {
      const payload = cipher.encrypt(SECRET);

      for (let index = 0; index < payload.length; index += 1) {
        const replacement = payload[index] === "A" ? "B" : "A";
        const altered = `${payload.slice(0, index)}${replacement}${payload.slice(index + 1)}`;

        const error = decryptionError(cipher, altered);

        expect(error, `character ${index}`).toBeInstanceOf(
          CipherDecryptionError
        );
        expect(String(error)).not.toContain(SECRET);
      }
    });

    it.each(["", "garbage", "v1.a.b", "v1...", "v1.a.b.c.d"])(
      "rejects the malformed payload %j",
      (malformed) => {
        expect(() => cipher.decrypt(malformed)).toThrow(CipherDecryptionError);
      }
    );
  });
};
