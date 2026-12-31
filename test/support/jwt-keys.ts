import { generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";

const asBase64Pem = (key: KeyObject, type: "pkcs8" | "spki"): string =>
  Buffer.from(key.export({ format: "pem", type })).toString("base64");

/** Key pair in the env format: PEM encoded as single-line base64. */
export const encodeKeyPair = (keys: {
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}) => ({
  JWT_PRIVATE_KEY: asBase64Pem(keys.privateKey, "pkcs8"),
  JWT_PUBLIC_KEY: asBase64Pem(keys.publicKey, "spki"),
});

/** A fresh Ed25519 pair and `kid`: tests never carry a fixed key (T5.01b). */
export const generateJwtEnv = () => ({
  JWT_KEY_ID: randomBytes(16).toString("hex"),
  ...encodeKeyPair(generateKeyPairSync("ed25519")),
});
