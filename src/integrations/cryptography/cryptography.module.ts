import { Module } from "@nestjs/common";
import { CipherGateway } from "./contracts/cipher.gateway";
import { PasswordHasherGateway } from "./contracts/password-hasher.gateway";
import { TokenEncrypterGateway } from "./contracts/token-encrypter.gateway";
import { Argon2Hasher } from "./providers/argon2/argon2-hasher";
import { JwtEncrypter } from "./providers/jose/jwt-encrypter";
import { AesGcmCipher } from "./providers/node-crypto/aes-gcm-cipher";

/**
 * Password hashing, symmetric encryption (T5.01a) and access tokens (T5.01b).
 * All run in the process, so they are not `@Resilient`. Not global: the module that needs a gateway
 * imports it. Needs `EnvModule`.
 */
@Module({
  exports: [CipherGateway, PasswordHasherGateway, TokenEncrypterGateway],
  providers: [
    { provide: CipherGateway, useClass: AesGcmCipher },
    { provide: PasswordHasherGateway, useClass: Argon2Hasher },
    { provide: TokenEncrypterGateway, useClass: JwtEncrypter },
  ],
})
export class CryptographyModule {}
