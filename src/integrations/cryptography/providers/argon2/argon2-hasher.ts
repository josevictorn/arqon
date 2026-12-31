import { Injectable } from "@nestjs/common";
import { Algorithm, hash, type Options, verify } from "@node-rs/argon2";
import { PasswordHasherGateway } from "@/integrations/cryptography/contracts/password-hasher.gateway";

/** OWASP profile for Argon2id: 19 MiB, 2 iterations, 1 lane. */
const ARGON2_OPTIONS: Options = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  parallelism: 1,
  timeCost: 2,
};

/** `code` of the error the library throws for a hash it cannot parse. */
const MALFORMED_HASH_CODE = "InvalidArg";

const isMalformedHash = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  error.code === MALFORMED_HASH_CODE;

/**
 * Argon2id (T5.01a). Only the async API: it runs in the libuv thread pool, so
 * the cost of the hash does not block the event loop. `verify` reads the
 * parameters from the hash, so changing them here keeps the old ones valid.
 */
@Injectable()
export class Argon2Hasher extends PasswordHasherGateway {
  hash(plain: string): Promise<string> {
    return hash(plain, ARGON2_OPTIONS);
  }

  async verify(plain: string, passwordHash: string): Promise<boolean> {
    try {
      return await verify(passwordHash, plain);
    } catch (error) {
      if (isMalformedHash(error)) {
        return false;
      }
      throw error;
    }
  }
}
