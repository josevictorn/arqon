import { describe, expect, it } from "vitest";
import { CipherDecryptionError } from "@/integrations/cryptography/contracts/cipher.gateway";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { describeCipherGatewayContract } from "@/test/contracts/cipher-gateway.contract";
import { generateMfaEncryptionKey } from "@/test/support/mfa-encryption-key";
import { AesGcmCipher } from "./aes-gcm-cipher";

const SECRET = "JBSWY3DPEHPK3PXP";

const makeCipher = (key = generateMfaEncryptionKey()): AesGcmCipher =>
  new AesGcmCipher(
    new EnvService({
      CORS_ORIGINS: [] as string[],
      JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
      MFA_ENCRYPTION_KEY: key,
    } as Env)
  );

describeCipherGatewayContract("AesGcmCipher", () => makeCipher());

describe("AesGcmCipher", () => {
  it("writes v1.<iv>.<tag>.<data> with a 12-byte IV and a 16-byte tag", () => {
    const [version, ...parts] = makeCipher().encrypt(SECRET).split(".");

    expect(version).toBe("v1");
    expect(parts.map((part) => Buffer.from(part, "base64url").length)).toEqual([
      12,
      16,
      SECRET.length,
    ]);
  });

  it.each([
    ["iv", 1],
    ["tag", 2],
    ["data", 3],
  ])("rejects a payload with one byte of the %s changed", (_, index) => {
    const cipher = makeCipher();
    const parts = cipher.encrypt(SECRET).split(".");
    const bytes = Buffer.from(parts[index] ?? "", "base64url");
    bytes.writeUInt8((bytes.readUInt8(0) + 1) % 256, 0);
    parts[index] = bytes.toString("base64url");

    expect(() => cipher.decrypt(parts.join("."))).toThrow(
      CipherDecryptionError
    );
  });

  it("rejects a truncated tag", () => {
    const cipher = makeCipher();
    const [version, iv, tag, data] = cipher.encrypt(SECRET).split(".");
    const short = Buffer.from(tag ?? "", "base64url")
      .subarray(0, 4)
      .toString("base64url");

    expect(() => cipher.decrypt([version, iv, short, data].join("."))).toThrow(
      CipherDecryptionError
    );
  });

  it("reads payloads of the same key only", () => {
    const key = generateMfaEncryptionKey();
    const payload = makeCipher(key).encrypt(SECRET);

    expect(makeCipher(key).decrypt(payload)).toBe(SECRET);
    expect(() => makeCipher().decrypt(payload)).toThrow(CipherDecryptionError);
  });
});
