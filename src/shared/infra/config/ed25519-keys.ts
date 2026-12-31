import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";

/**
 * Ed25519 keys as the env carries them: PEM encoded as single-line base64
 * (ADR-0015). Only `node:crypto`: `instrumentation.ts` loads the env schema.
 */

const PRIVATE_KEY_HEADER = "-----BEGIN PRIVATE KEY-----";
const PUBLIC_KEY_HEADER = "-----BEGIN PUBLIC KEY-----";

const parseKey = (
  encoded: string,
  header: string,
  create: (pem: string) => KeyObject
): KeyObject | undefined => {
  const pem = Buffer.from(encoded, "base64").toString("utf8");
  // `createPublicKey` also takes a private PEM: the header tells them apart.
  if (!pem.startsWith(header)) {
    return;
  }
  try {
    const key = create(pem);
    return key.asymmetricKeyType === "ed25519" ? key : undefined;
  } catch {
    // The OpenSSL error is dropped: the caller reports the env name only.
  }
};

/** The PKCS#8 private key, or `undefined` when it is not an Ed25519 one. */
export const parseEd25519PrivateKey = (
  encoded: string
): KeyObject | undefined =>
  parseKey(encoded, PRIVATE_KEY_HEADER, createPrivateKey);

/** The SPKI public key, or `undefined` when it is not an Ed25519 one. */
export const parseEd25519PublicKey = (encoded: string): KeyObject | undefined =>
  parseKey(encoded, PUBLIC_KEY_HEADER, createPublicKey);

export const isKeyPair = (
  privateKey: KeyObject,
  publicKey: KeyObject
): boolean => createPublicKey(privateKey).equals(publicKey);
