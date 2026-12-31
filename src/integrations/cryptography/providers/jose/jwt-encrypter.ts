import type { KeyObject } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { errors, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import {
  type AccessTokenPayload,
  type EncryptedAccessToken,
  InvalidAccessTokenError,
  TokenEncrypterGateway,
} from "@/integrations/cryptography/contracts/token-encrypter.gateway";
import { type Either, left, right } from "@/shared/core/logic/either";
import { EnvService } from "@/shared/infra/config/env.service";
import { uuidV7Schema } from "@/shared/infra/http/validation/uuid-v7.schema";

/** The only algorithm signed and accepted (ADR-0015). */
const ALGORITHM = "EdDSA";
const MS_PER_SECOND = 1000;

/** Drops the other claims (`iss`, `iat`, `exp`), already checked by `jose`. */
const payloadSchema = z.object({
  mfa: z.boolean(),
  sid: uuidV7Schema,
  sub: uuidV7Schema,
});

/**
 * Access token as a JWT signed with Ed25519 (T5.01b, ADR-0015). Signs with
 * `JWT_PRIVATE_KEY`; verifies with the key named by the `kid`: the active one
 * or one of `JWT_PREVIOUS_PUBLIC_KEYS`. The issuer is `APP_SLUG`.
 */
@Injectable()
export class JwtEncrypter extends TokenEncrypterGateway {
  private readonly expiresIn: number;
  private readonly issuer: string;
  private readonly keyId: string;
  private readonly privateKey: KeyObject;
  private readonly publicKeys: ReadonlyMap<string, KeyObject>;

  constructor(env: EnvService) {
    super();
    this.expiresIn = env.get("JWT_ACCESS_EXPIRES_IN");
    this.issuer = env.get("APP_SLUG");
    this.keyId = env.get("JWT_KEY_ID");
    this.privateKey = env.get("JWT_PRIVATE_KEY");
    this.publicKeys = new Map([
      ...env
        .get("JWT_PREVIOUS_PUBLIC_KEYS")
        .map(({ keyId, publicKey }) => [keyId, publicKey] as const),
      [this.keyId, env.get("JWT_PUBLIC_KEY")],
    ]);
  }

  async encrypt({
    mfa,
    sid,
    sub,
  }: AccessTokenPayload): Promise<EncryptedAccessToken> {
    const issuedAt = Math.floor(Date.now() / MS_PER_SECOND);
    const accessToken = await new SignJWT({ mfa, sid })
      .setProtectedHeader({ alg: ALGORITHM, kid: this.keyId })
      .setSubject(sub)
      .setIssuer(this.issuer)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + this.expiresIn)
      .sign(this.privateKey);
    return { accessToken, expiresIn: this.expiresIn };
  }

  async decrypt(
    token: string
  ): Promise<Either<InvalidAccessTokenError, AccessTokenPayload>> {
    try {
      const { payload } = await jwtVerify(
        token,
        ({ kid }) => this.publicKeyOf(kid),
        {
          algorithms: [ALGORITHM],
          issuer: this.issuer,
          requiredClaims: ["exp", "iat"],
        }
      );
      const claims = payloadSchema.safeParse(payload);
      return claims.success
        ? right(claims.data)
        : left(new InvalidAccessTokenError("invalid"));
    } catch (error) {
      // Any failure denies. The error is dropped: it may carry the claims.
      return left(
        new InvalidAccessTokenError(
          error instanceof errors.JWTExpired ? "expired" : "invalid"
        )
      );
    }
  }

  private publicKeyOf(keyId: string | undefined): KeyObject {
    const key = this.publicKeys.get(keyId ?? "");
    if (key === undefined) {
      throw new errors.JWKSNoMatchingKey();
    }
    return key;
  }
}
