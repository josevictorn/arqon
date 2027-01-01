import type { INestApplicationContext } from "@nestjs/common";
import {
  type AccessTokenPayload,
  TokenEncrypterGateway,
} from "@/integrations/cryptography/contracts/token-encrypter.gateway";
import { fakeUuidV7 } from "@/test/factories/fake-ids";

export interface TestLogin {
  /** Ready to spread into the headers of `inject`. */
  readonly headers: { readonly authorization: string };
  readonly payload: AccessTokenPayload;
  readonly token: string;
}

/**
 * Logs a user in for an e2e (T5.06a): a real access token, signed by the
 * `TokenEncrypterGateway` of `app`. A new user and session by default.
 */
export const loginAs = async (
  app: INestApplicationContext,
  overrides: Partial<AccessTokenPayload> = {}
): Promise<TestLogin> => {
  const payload: AccessTokenPayload = {
    mfa: false,
    sid: fakeUuidV7(),
    sub: fakeUuidV7(),
    ...overrides,
  };
  const { accessToken } = await app
    .get(TokenEncrypterGateway, { strict: false })
    .encrypt(payload);
  return {
    headers: { authorization: `Bearer ${accessToken}` },
    payload,
    token: accessToken,
  };
};
