export interface CreateUploadUrlInput {
  /** Exact size of the file, in bytes: an upload of another size is refused. */
  readonly contentLength: number;
  /** MIME type: an upload with another `Content-Type` is refused. */
  readonly contentType: string;
  readonly expiresInSeconds: number;
  /** Path of the object in the bucket, e.g. `avatars/<userId>/<id>.png`. */
  readonly key: string;
}

export interface StoredObjectMetadata {
  /** In bytes. */
  readonly contentLength: number;
  readonly contentType: string;
}

/**
 * The storage refused the request for a reason that trying again does not
 * solve: wrong credentials, missing permission or bucket. A configuration
 * failure, not a business one, so it is not a `DomainError` and answers `500`
 * (ADR-0045).
 */
export class StorageRequestRejectedError extends Error {
  readonly upstreamStatus: number;

  constructor(upstreamStatus: number, options?: ErrorOptions) {
    super(`The storage refused the request (HTTP ${upstreamStatus}).`, options);
    this.name = "StorageRequestRejectedError";
    this.upstreamStatus = upstreamStatus;
  }
}

/** Files the client sends straight to the object storage (T5.02). */
export abstract class StorageGateway {
  /**
   * URL for one `PUT` of the file, straight from the client, with the declared
   * `Content-Type` and size.
   */
  abstract createUploadUrl(input: CreateUploadUrlInput): Promise<string>;

  /** Deletes the object. Deleting a missing one is not an error. */
  abstract delete(key: string, signal?: AbortSignal): Promise<void>;

  /** What was stored under `key`, or `null` if there is no such object. */
  abstract getMetadata(
    key: string,
    signal?: AbortSignal
  ): Promise<StoredObjectMetadata | null>;

  /**
   * Permanent URL of the object. Readable without credentials only under the
   * public prefix `avatars/` (ADR-0045).
   */
  abstract getPublicUrl(key: string): string;
}
