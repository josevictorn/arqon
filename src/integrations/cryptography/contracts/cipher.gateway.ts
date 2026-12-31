/** Closed list, so the message can never carry payload or content. */
export type CipherDecryptionFailure = "malformed" | "not authentic";

/**
 * The payload was altered, is malformed or was encrypted with another key. Not
 * a `DomainError`: no user input leads here.
 */
export class CipherDecryptionError extends Error {
  constructor(failure: CipherDecryptionFailure, options?: ErrorOptions) {
    super(`Could not decrypt the payload: ${failure}.`, options);
    this.name = "CipherDecryptionError";
  }
}

/**
 * Authenticated encryption of short secrets kept at rest, such as the TOTP
 * secret of the MFA (T5.01a). The payload is opaque text, safe to store.
 */
export abstract class CipherGateway {
  /** Encrypts `plain`: two calls never return the same payload. */
  abstract encrypt(plain: string): string;

  /**
   * The text given to `encrypt`.
   * @throws CipherDecryptionError when the payload is malformed or not authentic.
   */
  abstract decrypt(payload: string): string;
}
