import { randomBytes } from "node:crypto";

/** A fresh `MFA_ENCRYPTION_KEY`: tests never carry a fixed secret (T5.01a). */
export const generateMfaEncryptionKey = (): string =>
  randomBytes(32).toString("hex");
