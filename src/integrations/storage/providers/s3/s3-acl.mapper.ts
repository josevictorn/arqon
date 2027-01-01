import type { HeadObjectCommandOutput } from "@aws-sdk/client-s3";
import {
  StorageRequestRejectedError,
  type StoredObjectMetadata,
} from "@/integrations/storage/contracts/storage.gateway";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";

/** What S3 assumes for an object stored with no type. */
const DEFAULT_CONTENT_TYPE = "application/octet-stream";
const NOT_FOUND = 404;

/** The fields read from an SDK or Node error, all of them optional. */
interface S3ErrorShape {
  readonly $metadata?: { readonly httpStatusCode?: number };
  readonly code?: unknown;
  readonly name?: unknown;
}

const shapeOf = (error: unknown): S3ErrorShape =>
  typeof error === "object" && error !== null ? error : {};

const statusOf = (error: unknown): number | undefined =>
  shapeOf(error).$metadata?.httpStatusCode;

/** Translates what the S3 SDK returns and throws to the storage contract. */
export class S3AclMapper {
  static toMetadata(
    output: Pick<HeadObjectCommandOutput, "ContentLength" | "ContentType">
  ): StoredObjectMetadata {
    if (output.ContentLength === undefined) {
      // Never assume 0: the caller uses the size to enforce a limit.
      throw new Error("The storage answered without the object size.");
    }
    return {
      contentLength: output.ContentLength,
      contentType: output.ContentType ?? DEFAULT_CONTENT_TYPE,
    };
  }

  static isNotFound(error: unknown): boolean {
    return statusOf(error) === NOT_FOUND;
  }

  /** The error to throw in place of `error`; an unknown one is kept as is. */
  static toError(error: unknown): unknown {
    const status = statusOf(error);
    if (status !== undefined) {
      return TransientIntegrationError.isTransientStatus(status)
        ? TransientIntegrationError.fromHttpStatus(status, { cause: error })
        : new StorageRequestRejectedError(status, { cause: error });
    }
    const { code, name } = shapeOf(error);
    if (name === "TimeoutError") {
      return TransientIntegrationError.timeout(error);
    }
    // Node network failures carry a code (ECONNREFUSED, ENOTFOUND...). An
    // abort is a decision of the caller: retrying it would be wrong.
    return typeof code === "string" && name !== "AbortError"
      ? TransientIntegrationError.network(error)
      : error;
  }
}
