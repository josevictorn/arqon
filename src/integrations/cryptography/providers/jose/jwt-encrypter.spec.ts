import { createPrivateKey, type KeyObject } from "node:crypto";
import { decodeJwt, decodeProtectedHeader, SignJWT, UnsecuredJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { InvalidAccessTokenError } from "@/integrations/cryptography/contracts/token-encrypter.gateway";
import { EnvService } from "@/shared/infra/config/env.service";
import { parseEnv } from "@/shared/infra/config/load-env";
import { describeTokenEncrypterGatewayContract } from "@/test/contracts/token-encrypter-gateway.contract";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { generateJwtEnv } from "@/test/support/jwt-keys";
import { generateMfaEncryptionKey } from "@/test/support/mfa-encryption-key";
import { JwtEncrypter } from "./jwt-encrypter";

const ISSUER = "acme-cloud";
const KEYS = generateJwtEnv();

/** Through the real schema, so the keys arrive as in the app. */
const makeEncrypter = (overrides: NodeJS.ProcessEnv = {}): JwtEncrypter => {
  const env = parseEnv({
    APP_NAME: "Acme Cloud",
    APP_SLUG: ISSUER,
    APP_WEB_URL: "https://app.acme.test",
    CORS_ORIGINS: "",
    DATABASE_URL: "postgresql://user:pass@localhost:5432/acme",
    MAIL_FROM: "Acme <no-reply@acme.test>",
    MFA_ENCRYPTION_KEY: generateMfaEncryptionKey(),
    MONGODB_URI: "mongodb://localhost:27017/acme",
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
    REDIS_URL: "redis://localhost:6379",
    S3_ACCESS_KEY: "access",
    S3_BUCKET: "acme-files",
    S3_PUBLIC_URL: "https://cdn.acme.test",
    S3_REGION: "us-east-1",
    S3_SECRET_KEY: "secret",
    SMTP_HOST: "smtp.acme.test",
    SMTP_PORT: "587",
    ...KEYS,
    ...overrides,
  });
  if (env.isLeft()) {
    throw new Error(JSON.stringify(env.value));
  }
  return new JwtEncrypter(new EnvService(env.value));
};

const privateKeyOf = (keys: { JWT_PRIVATE_KEY: string }): KeyObject =>
  createPrivateKey(Buffer.from(keys.JWT_PRIVATE_KEY, "base64").toString());

const makePayload = () => ({ mfa: true, sid: fakeUuidV7(), sub: fakeUuidV7() });

const nowInSeconds = () => Math.floor(Date.now() / 1000);

const makeClaims = () => ({
  ...makePayload(),
  exp: nowInSeconds() + 60,
  iat: nowInSeconds(),
  iss: ISSUER,
});

/** Signs `claims` as they are, with the active key unless told otherwise. */
const sign = (
  claims: Record<string, unknown>,
  { alg = "EdDSA", key = privateKeyOf(KEYS) as KeyObject | Uint8Array } = {},
  header: Record<string, unknown> = { kid: KEYS.JWT_KEY_ID }
): Promise<string> =>
  new SignJWT(claims).setProtectedHeader({ alg, ...header }).sign(key);

const expectInvalid = async (token: string) => {
  const result = await makeEncrypter().decrypt(token);

  expect(result.isLeft()).toBe(true);
  expect(result.value).toStrictEqual(new InvalidAccessTokenError("invalid"));
};

describeTokenEncrypterGatewayContract("JwtEncrypter", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  return {
    advance: (ms) => vi.setSystemTime(Date.now() + ms),
    gateway: makeEncrypter(),
    teardown: () => vi.useRealTimers(),
  };
});

describe("JwtEncrypter", () => {
  it("signs with EdDSA, the active kid and the ADR-0015 claims only", async () => {
    const payload = makePayload();

    const { accessToken, expiresIn } = await makeEncrypter({
      JWT_ACCESS_EXPIRES_IN: "5m",
    }).encrypt(payload);
    const claims = decodeJwt(accessToken);

    expect(expiresIn).toBe(300);
    expect(decodeProtectedHeader(accessToken)).toEqual({
      alg: "EdDSA",
      kid: KEYS.JWT_KEY_ID,
    });
    expect(claims).toEqual({
      ...payload,
      exp: (claims.iat ?? 0) + 300,
      iat: expect.any(Number),
      iss: ISSUER,
    });
  });

  it("accepts the token the rejection cases below start from", async () => {
    const claims = makeClaims();
    const { mfa, sid, sub } = claims;

    const result = await makeEncrypter().decrypt(await sign(claims));

    expect(result.value).toStrictEqual({ mfa, sid, sub });
  });

  it("rejects alg: none", async () => {
    await expectInvalid(new UnsecuredJWT(makeClaims()).encode());

    const header = Buffer.from(
      JSON.stringify({ alg: "none", kid: KEYS.JWT_KEY_ID })
    ).toString("base64url");
    const claims = Buffer.from(JSON.stringify(makeClaims())).toString(
      "base64url"
    );
    await expectInvalid(`${header}.${claims}.`);
  });

  it.each([
    ["as in the env", Buffer.from(KEYS.JWT_PUBLIC_KEY)],
    ["as a PEM", Buffer.from(KEYS.JWT_PUBLIC_KEY, "base64")],
  ])("rejects HS256 signed with the public key %s", async (_, key) => {
    await expectInvalid(await sign(makeClaims(), { alg: "HS256", key }));
  });

  it.each([
    ["unknown", { kid: "unknown" }],
    ["missing", {}],
  ])("rejects a token with the kid %s", async (_, header) => {
    await expectInvalid(await sign(makeClaims(), {}, header));
  });

  it("rejects a token of another key that claims the active kid", async () => {
    const key = privateKeyOf(generateJwtEnv());

    await expectInvalid(await sign(makeClaims(), { key }));
  });

  it.each(["exp", "iat", "iss", "mfa", "sid", "sub"])(
    "rejects a token without %s",
    async (claim) => {
      await expectInvalid(await sign({ ...makeClaims(), [claim]: undefined }));
    }
  );

  it.each([
    ["iss", "other-app"],
    ["mfa", "true"],
    ["sid", "not-a-uuid"],
    ["sub", "7c9e6679-7425-40de-944b-e07fc1f90ae7"],
  ])("rejects a token with %s=%j", async (claim, value) => {
    await expectInvalid(await sign({ ...makeClaims(), [claim]: value }));
  });

  it("accepts a token of the previous key only while it is listed", async () => {
    const next = generateJwtEnv();
    const payload = makePayload();
    const { accessToken } = await makeEncrypter().encrypt(payload);

    const listed = await makeEncrypter({
      ...next,
      JWT_PREVIOUS_PUBLIC_KEYS: `${KEYS.JWT_KEY_ID}:${KEYS.JWT_PUBLIC_KEY}`,
    }).decrypt(accessToken);
    const unlisted = await makeEncrypter(next).decrypt(accessToken);

    expect(listed.value).toStrictEqual(payload);
    expect(unlisted.value).toStrictEqual(
      new InvalidAccessTokenError("invalid")
    );
  });
});
