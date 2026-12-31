import {
  type AccessTokenPayload,
  type EncryptedAccessToken,
  InvalidAccessTokenError,
  TokenEncrypterGateway,
} from "@/integrations/cryptography/contracts/token-encrypter.gateway";
import { type Either, left, right } from "@/shared/core/logic/either";
import type { Clock } from "./fake-clock";

const EXPIRES_IN_SECONDS = 900;
const MS_PER_SECOND = 1000;

interface IssuedToken {
  readonly expiresAt: number;
  readonly payload: AccessTokenPayload;
}

/**
 * `TokenEncrypterGateway` in memory (T5.01b): tokens are opaque ids of the
 * payloads this instance issued, valid for 15 minutes of `now`. Behaviour
 * proved by `test/contracts/token-encrypter-gateway.contract.ts`.
 */
export class FakeTokenEncrypter extends TokenEncrypterGateway {
  private readonly issued = new Map<string, IssuedToken>();
  private readonly now: Clock;

  constructor(now: Clock = Date.now) {
    super();
    this.now = now;
  }

  encrypt({
    mfa,
    sid,
    sub,
  }: AccessTokenPayload): Promise<EncryptedAccessToken> {
    const accessToken = `fake-access-token.${this.issued.size + 1}`;
    this.issued.set(accessToken, {
      expiresAt: this.now() + EXPIRES_IN_SECONDS * MS_PER_SECOND,
      payload: { mfa, sid, sub },
    });
    return Promise.resolve({ accessToken, expiresIn: EXPIRES_IN_SECONDS });
  }

  decrypt(
    token: string
  ): Promise<Either<InvalidAccessTokenError, AccessTokenPayload>> {
    const issued = this.issued.get(token);
    if (issued === undefined) {
      return Promise.resolve(left(new InvalidAccessTokenError("invalid")));
    }
    return Promise.resolve(
      this.now() >= issued.expiresAt
        ? left(new InvalidAccessTokenError("expired"))
        : right(issued.payload)
    );
  }
}
