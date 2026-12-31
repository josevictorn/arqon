import { PasswordHasherGateway } from "@/integrations/cryptography/contracts/password-hasher.gateway";
import { settle } from "@/test/support/settle";

const HASH_PATTERN = /^fake-hash\.\d+\.(?<encoded>[\w-]*)$/u;

/**
 * `PasswordHasherGateway` without the cost of Argon2 (T5.01a). Reversible, for
 * tests only; behaviour proved by `test/contracts/password-hasher-gateway.contract.ts`.
 */
export class FakePasswordHasher extends PasswordHasherGateway {
  private salt = 0;

  hash(plain: string): Promise<string> {
    return settle(() => {
      this.salt += 1;
      return `fake-hash.${this.salt}.${Buffer.from(plain).toString("base64url")}`;
    });
  }

  verify(plain: string, hash: string): Promise<boolean> {
    return settle(
      () =>
        HASH_PATTERN.exec(hash)?.groups?.encoded ===
        Buffer.from(plain).toString("base64url")
    );
  }
}
