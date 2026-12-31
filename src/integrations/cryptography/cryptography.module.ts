import { Module } from "@nestjs/common";
import { CipherGateway } from "./contracts/cipher.gateway";
import { PasswordHasherGateway } from "./contracts/password-hasher.gateway";
import { Argon2Hasher } from "./providers/argon2/argon2-hasher";
import { AesGcmCipher } from "./providers/node-crypto/aes-gcm-cipher";

/**
 * Password hashing and symmetric encryption (T5.01a). Both run in the process,
 * so they are not `@Resilient`. Not global: the module that needs a gateway
 * imports it. Needs `EnvModule`.
 */
@Module({
  exports: [CipherGateway, PasswordHasherGateway],
  providers: [
    { provide: CipherGateway, useClass: AesGcmCipher },
    { provide: PasswordHasherGateway, useClass: Argon2Hasher },
  ],
})
export class CryptographyModule {}
