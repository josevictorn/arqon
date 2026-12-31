import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
  CipherDecryptionError,
  CipherGateway,
} from "@/integrations/cryptography/contracts/cipher.gateway";
import { EnvService } from "@/shared/infra/config/env.service";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Names key and format, so a future rotation can tell payloads apart. */
const VERSION = "v1";
const PAYLOAD_PARTS = 4;

/** Strict base64url: Node ignores invalid characters and stray bits. */
const decodePart = (part: string): Buffer => {
  const bytes = Buffer.from(part, "base64url");
  if (bytes.toString("base64url") !== part) {
    throw new CipherDecryptionError("malformed");
  }
  return bytes;
};

/**
 * AES-256-GCM with `MFA_ENCRYPTION_KEY` (T5.01a). Payload:
 * `v1.<iv>.<tag>.<data>`, in base64url, with a random IV per operation.
 */
@Injectable()
export class AesGcmCipher extends CipherGateway {
  private readonly key: Buffer;

  constructor(env: EnvService) {
    super();
    this.key = Buffer.from(env.get("MFA_ENCRYPTION_KEY"), "hex");
  }

  encrypt(plain: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, {
      authTagLength: TAG_BYTES,
    });
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const parts = [iv, cipher.getAuthTag(), data];
    return [VERSION, ...parts.map((part) => part.toString("base64url"))].join(
      "."
    );
  }

  decrypt(payload: string): string {
    const parts = payload.split(".");
    const [version, iv, tag, data] = parts;
    if (
      parts.length !== PAYLOAD_PARTS ||
      version !== VERSION ||
      iv === undefined ||
      tag === undefined ||
      data === undefined
    ) {
      throw new CipherDecryptionError("malformed");
    }
    return this.open(decodePart(iv), decodePart(tag), decodePart(data));
  }

  private open(iv: Buffer, tag: Buffer, data: Buffer): string {
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new CipherDecryptionError("malformed");
    }
    const decipher = createDecipheriv(ALGORITHM, this.key, iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(data), decipher.final()]).toString(
        "utf8"
      );
    } catch (error) {
      throw new CipherDecryptionError("not authentic", { cause: error });
    }
  }
}
