import {
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import {
  type CreateUploadUrlInput,
  StorageGateway,
  type StoredObjectMetadata,
} from "@/integrations/storage/contracts/storage.gateway";
import { EnvService } from "@/shared/infra/config/env.service";
import { Resilient } from "@/shared/infra/resilience/resilient.decorator";
import { S3AclMapper } from "./s3-acl.mapper";

/**
 * The SDK leaves `content-type` out of the signature by default, and the
 * storage would then accept any type.
 */
const SIGNED_HEADERS = ["host", "content-type", "content-length"];

const createClient = (env: EnvService): S3Client => {
  const endpoint = env.get("S3_ENDPOINT");
  return new S3Client({
    credentials: {
      accessKeyId: env.get("S3_ACCESS_KEY"),
      secretAccessKey: env.get("S3_SECRET_KEY"),
    },
    forcePathStyle: env.get("S3_FORCE_PATH_STYLE"),
    // Only `@Resilient` retries (ADR-0005).
    maxAttempts: 1,
    region: env.get("S3_REGION"),
    // Otherwise the upload URL carries the checksum of an empty body.
    requestChecksumCalculation: "WHEN_REQUIRED",
    ...(endpoint !== undefined && { endpoint }),
  });
};

const requestOptions = (signal: AbortSignal | undefined) =>
  signal === undefined ? {} : { abortSignal: signal };

/** `StorageGateway` over any S3-compatible service (T5.02). */
@Injectable()
export class S3StorageAdapter
  extends StorageGateway
  implements OnModuleDestroy
{
  private readonly bucket: string;
  private readonly client: S3Client;
  private readonly publicUrl: string;

  constructor(env: EnvService) {
    super();
    this.bucket = env.get("S3_BUCKET");
    this.client = createClient(env);
    this.publicUrl = env.get("S3_PUBLIC_URL");
  }

  onModuleDestroy(): void {
    this.client.destroy();
  }

  /** Computed locally, with no request: not `@Resilient`. */
  createUploadUrl(input: CreateUploadUrlInput): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      ContentLength: input.contentLength,
      ContentType: input.contentType,
      Key: input.key,
    });
    return getSignedUrl(this.client, command, {
      expiresIn: input.expiresInSeconds,
      signableHeaders: new Set(SIGNED_HEADERS),
    });
  }

  @Resilient("storage.s3")
  async delete(key: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
        requestOptions(signal)
      );
    } catch (error) {
      throw S3AclMapper.toError(error);
    }
  }

  @Resilient("storage.s3")
  async getMetadata(
    key: string,
    signal?: AbortSignal
  ): Promise<StoredObjectMetadata | null> {
    try {
      const output = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        requestOptions(signal)
      );
      return S3AclMapper.toMetadata(output);
    } catch (error) {
      if (S3AclMapper.isNotFound(error)) {
        return null;
      }
      throw S3AclMapper.toError(error);
    }
  }

  getPublicUrl(key: string): string {
    const path = key.split("/").map(encodeURIComponent).join("/");
    return `${this.publicUrl}/${path}`;
  }
}
