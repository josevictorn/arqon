import { Global, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { expect, it } from "vitest";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { generateMfaEncryptionKey } from "@/test/support/mfa-encryption-key";
import { CipherGateway } from "./contracts/cipher.gateway";
import { PasswordHasherGateway } from "./contracts/password-hasher.gateway";
import { CryptographyModule } from "./cryptography.module";
import { Argon2Hasher } from "./providers/argon2/argon2-hasher";
import { AesGcmCipher } from "./providers/node-crypto/aes-gcm-cipher";

@Global()
@Module({
  exports: [EnvService],
  providers: [
    {
      provide: EnvService,
      useFactory: () =>
        new EnvService({
          CORS_ORIGINS: [] as string[],
          MFA_ENCRYPTION_KEY: generateMfaEncryptionKey(),
        } as Env),
    },
  ],
})
class TestEnvModule {}

it("binds each gateway to its adapter, with the env injected", async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [TestEnvModule, CryptographyModule],
  }).compile();
  const cipher = moduleRef.get(CipherGateway);

  expect(cipher).toBeInstanceOf(AesGcmCipher);
  expect(cipher.decrypt(cipher.encrypt("secret"))).toBe("secret");
  expect(moduleRef.get(PasswordHasherGateway)).toBeInstanceOf(Argon2Hasher);
});
