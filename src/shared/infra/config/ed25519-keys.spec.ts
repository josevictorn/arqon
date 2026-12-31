import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encodeKeyPair, generateJwtEnv } from "@/test/support/jwt-keys";
import {
  isKeyPair,
  parseEd25519PrivateKey,
  parseEd25519PublicKey,
} from "./ed25519-keys";

const base64 = (text: string) => Buffer.from(text).toString("base64");

const ED25519 = generateJwtEnv();
const RSA = encodeKeyPair(generateKeyPairSync("rsa", { modulusLength: 2048 }));

describe("parseEd25519PrivateKey / parseEd25519PublicKey", () => {
  it("reads both keys of a pair", () => {
    const privateKey = parseEd25519PrivateKey(ED25519.JWT_PRIVATE_KEY);
    const publicKey = parseEd25519PublicKey(ED25519.JWT_PUBLIC_KEY);

    expect(privateKey?.type).toBe("private");
    expect(publicKey?.type).toBe("public");
  });

  it.each([
    ["empty", ""],
    ["not a PEM", base64("garbage")],
    ["the other half of the pair", ED25519.JWT_PUBLIC_KEY],
    ["RSA", RSA.JWT_PRIVATE_KEY],
    ["a broken PEM", base64("-----BEGIN PRIVATE KEY-----\nAAAA\n")],
  ])("rejects a private key that is %s", (_, encoded) => {
    expect(parseEd25519PrivateKey(encoded)).toBeUndefined();
  });

  it.each([
    ["empty", ""],
    ["not a PEM", base64("garbage")],
    ["the other half of the pair", ED25519.JWT_PRIVATE_KEY],
    ["RSA", RSA.JWT_PUBLIC_KEY],
    ["a broken PEM", base64("-----BEGIN PUBLIC KEY-----\nAAAA\n")],
  ])("rejects a public key that is %s", (_, encoded) => {
    expect(parseEd25519PublicKey(encoded)).toBeUndefined();
  });
});

describe("isKeyPair", () => {
  it("tells a pair from two unrelated keys", () => {
    const first = generateKeyPairSync("ed25519");
    const second = generateKeyPairSync("ed25519");

    expect(isKeyPair(first.privateKey, first.publicKey)).toBe(true);
    expect(isKeyPair(first.privateKey, second.publicKey)).toBe(false);
  });
});
