import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  InvalidAccessTokenError,
  type TokenEncrypterGateway,
} from "@/integrations/cryptography/contracts/token-encrypter.gateway";
import { fakeUuidV7 } from "@/test/factories/fake-ids";

export interface TokenEncrypterContractSetup {
  /** Moves the time the gateway sees. */
  readonly advance: (ms: number) => void;
  readonly gateway: TokenEncrypterGateway;
  readonly teardown?: () => void;
}

const MS_PER_SECOND = 1000;

const makePayload = (mfa = false) => ({
  mfa,
  sid: fakeUuidV7(),
  sub: fakeUuidV7(),
});

/**
 * Shared behaviour of every `TokenEncrypterGateway` (T5.01b): runs against the
 * `JwtEncrypter` and the `FakeTokenEncrypter`, so the fake cannot drift.
 */
export const describeTokenEncrypterGatewayContract = (
  name: string,
  setup: () => TokenEncrypterContractSetup
): void => {
  describe(`${name} — TokenEncrypterGateway contract`, () => {
    let context: TokenEncrypterContractSetup;

    beforeEach(() => {
      context = setup();
    });

    afterEach(() => {
      context.teardown?.();
    });

    it.each([true, false])("round-trips a payload with mfa=%s", async (mfa) => {
      const payload = makePayload(mfa);

      const { accessToken } = await context.gateway.encrypt(payload);
      const result = await context.gateway.decrypt(accessToken);

      expect(result.isRight()).toBe(true);
      expect(result.value).toStrictEqual(payload);
    });

    it("rejects the token as expired once expiresIn seconds have passed", async () => {
      const { accessToken, expiresIn } = await context.gateway.encrypt(
        makePayload()
      );

      context.advance((expiresIn - 1) * MS_PER_SECOND);
      expect((await context.gateway.decrypt(accessToken)).isRight()).toBe(true);

      context.advance(MS_PER_SECOND);
      const expired = await context.gateway.decrypt(accessToken);
      expect(expired.isLeft()).toBe(true);
      expect(expired.value).toStrictEqual(
        new InvalidAccessTokenError("expired")
      );
    });

    it("rejects an altered token without exposing it", async () => {
      const { accessToken } = await context.gateway.encrypt(makePayload());
      const index = accessToken.lastIndexOf(".") + 1;
      const replacement = accessToken[index] === "A" ? "B" : "A";
      const altered = `${accessToken.slice(0, index)}${replacement}${accessToken.slice(index + 1)}`;

      const result = await context.gateway.decrypt(altered);

      expect(result.isLeft()).toBe(true);
      expect(result.value).toStrictEqual(
        new InvalidAccessTokenError("invalid")
      );
    });

    it.each(["", "garbage", "a.b.c", ".."])(
      "rejects the malformed token %j",
      async (malformed) => {
        const result = await context.gateway.decrypt(malformed);

        expect(result.value).toStrictEqual(
          new InvalidAccessTokenError("invalid")
        );
      }
    );
  });
};
