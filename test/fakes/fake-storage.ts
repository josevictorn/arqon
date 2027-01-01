import {
  type CreateUploadUrlInput,
  StorageGateway,
  type StoredObjectMetadata,
} from "@/integrations/storage/contracts/storage.gateway";
import type { StorageUpload } from "@/test/contracts/storage-gateway.contract";
import type { Clock } from "@/test/fakes/fake-clock";

const BASE_URL = "https://storage.test";
const MS_PER_SECOND = 1000;

interface PendingUpload extends CreateUploadUrlInput {
  readonly expiresAt: number;
}

/**
 * `StorageGateway` in memory (T5.02). `upload` plays the client that `PUT`s the
 * file. Behaviour proved by `test/contracts/storage-gateway.contract.ts`.
 */
export class FakeStorage extends StorageGateway {
  private readonly objects = new Map<string, StoredObjectMetadata>();
  private readonly uploads = new Map<string, PendingUpload>();
  private readonly now: Clock;

  constructor(now: Clock = Date.now) {
    super();
    this.now = now;
  }

  createUploadUrl(input: CreateUploadUrlInput): Promise<string> {
    const url = `${BASE_URL}/uploads/${this.uploads.size + 1}`;
    this.uploads.set(url, {
      ...input,
      expiresAt: this.now() + input.expiresInSeconds * MS_PER_SECOND,
    });
    return Promise.resolve(url);
  }

  /** Whether the storage accepted the file sent to a `createUploadUrl` URL. */
  upload(url: string, file: StorageUpload): Promise<boolean> {
    const pending = this.uploads.get(url);
    const contentLength = Buffer.byteLength(file.body);
    if (
      pending === undefined ||
      this.now() >= pending.expiresAt ||
      file.contentType !== pending.contentType ||
      contentLength !== pending.contentLength
    ) {
      return Promise.resolve(false);
    }
    this.objects.set(pending.key, {
      contentLength,
      contentType: file.contentType,
    });
    return Promise.resolve(true);
  }

  delete(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }

  getMetadata(key: string): Promise<StoredObjectMetadata | null> {
    return Promise.resolve(this.objects.get(key) ?? null);
  }

  getPublicUrl(key: string): string {
    return `${BASE_URL}/public/${key}`;
  }
}
