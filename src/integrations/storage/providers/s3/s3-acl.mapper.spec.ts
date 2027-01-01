import { describe, expect, it } from "vitest";
import { StorageRequestRejectedError } from "@/integrations/storage/contracts/storage.gateway";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";
import { S3AclMapper } from "./s3-acl.mapper";

const sdkError = (httpStatusCode: number) =>
  Object.assign(new Error("upstream"), { $metadata: { httpStatusCode } });

const named = (name: string, props: object = {}) =>
  Object.assign(new Error(name), { name, ...props });

describe("S3AclMapper", () => {
  it("maps the metadata, with the S3 default for a missing type", () => {
    expect(
      S3AclMapper.toMetadata({ ContentLength: 5, ContentType: "image/png" })
    ).toEqual({ contentLength: 5, contentType: "image/png" });
    expect(S3AclMapper.toMetadata({ ContentLength: 0 })).toEqual({
      contentLength: 0,
      contentType: "application/octet-stream",
    });
  });

  it("refuses an answer with no size", () => {
    expect(() => S3AclMapper.toMetadata({})).toThrow("object size");
  });

  it.each([
    [429, "rate_limited"],
    [500, "server_error"],
    [503, "server_error"],
  ])("maps HTTP %i to a transient %s error", (status, failure) => {
    const cause = sdkError(status);

    const error = S3AclMapper.toError(cause);

    expect(error).toBeInstanceOf(TransientIntegrationError);
    expect(error).toMatchObject({ cause, failure, upstreamStatus: status });
  });

  it.each([400, 403, 404])("maps HTTP %i to a rejected request", (status) => {
    const cause = sdkError(status);

    const error = S3AclMapper.toError(cause);

    expect(error).toBeInstanceOf(StorageRequestRejectedError);
    expect(error).toMatchObject({ cause, upstreamStatus: status });
  });

  it("maps a failure with no answer to a network or timeout error", () => {
    // What the SDK really throws: `$metadata` with no status.
    const refused = named("AggregateError", {
      $metadata: { attempts: 1 },
      code: "ECONNREFUSED",
    });

    expect(S3AclMapper.toError(refused)).toMatchObject({ failure: "network" });
    expect(S3AclMapper.toError(named("TimeoutError"))).toMatchObject({
      failure: "timeout",
    });
  });

  it.each([
    ["an abort of the caller", named("AbortError", { code: "ABORT_ERR" })],
    ["an unknown error", new TypeError("bug")],
    ["a value that is not an error", "boom"],
  ])("keeps %s as is", (_, error) => {
    expect(S3AclMapper.toError(error)).toBe(error);
  });

  it("recognizes only a 404 as not found", () => {
    expect(S3AclMapper.isNotFound(sdkError(404))).toBe(true);
    expect(S3AclMapper.isNotFound(sdkError(403))).toBe(false);
    expect(S3AclMapper.isNotFound(undefined)).toBe(false);
  });
});
