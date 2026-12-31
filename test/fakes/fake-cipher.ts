import {
  CipherDecryptionError,
  CipherGateway,
} from "@/integrations/cryptography/contracts/cipher.gateway";

/**
 * `CipherGateway` in memory (T5.01a): payloads are opaque ids of the texts this
 * instance encrypted, so any other payload fails to decrypt, as with a wrong
 * key. Behaviour proved by `test/contracts/cipher-gateway.contract.ts`.
 */
export class FakeCipher extends CipherGateway {
  private readonly plainByPayload = new Map<string, string>();

  encrypt(plain: string): string {
    const payload = `fake-cipher.${this.plainByPayload.size + 1}`;
    this.plainByPayload.set(payload, plain);
    return payload;
  }

  decrypt(payload: string): string {
    const plain = this.plainByPayload.get(payload);
    if (plain === undefined) {
      throw new CipherDecryptionError("not authentic");
    }
    return plain;
  }
}
