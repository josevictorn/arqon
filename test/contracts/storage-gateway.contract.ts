import { beforeEach, describe, expect, it } from "vitest";
import type { StorageGateway } from "@/integrations/storage/contracts/storage.gateway";

export interface StorageUpload {
  readonly body: string;
  readonly contentType: string;
}

export interface StorageContractSetup {
  /** Returns once a URL valid for `seconds` has expired. */
  readonly expire: (seconds: number) => Promise<void>;
  /** A key no other test uses. */
  readonly newKey: () => string;
  readonly storage: StorageGateway;
  /** `PUT`s the file as the client does: whether the storage accepted it. */
  readonly upload: (url: string, file: StorageUpload) => Promise<boolean>;
}

const FILE: StorageUpload = { body: "hello", contentType: "image/png" };

/**
 * Shared behaviour of every `StorageGateway` (T5.02): runs against the
 * `S3StorageAdapter` (RustFS) and the `FakeStorage`, so the fake cannot drift.
 */
export const describeStorageGatewayContract = (
  name: string,
  setup: () => StorageContractSetup
): void => {
  describe(`${name} — StorageGateway contract`, () => {
    let context: StorageContractSetup;
    let key: string;

    const createUrl = (expiresInSeconds = 60) =>
      context.storage.createUploadUrl({
        contentLength: FILE.body.length,
        contentType: FILE.contentType,
        expiresInSeconds,
        key,
      });

    beforeEach(() => {
      context = setup();
      key = context.newKey();
    });

    it("stores the uploaded file with its type and size", async () => {
      await expect(context.upload(await createUrl(), FILE)).resolves.toBe(true);

      await expect(context.storage.getMetadata(key)).resolves.toEqual({
        contentLength: 5,
        contentType: "image/png",
      });
    });

    it.each([
      ["another type", { ...FILE, contentType: "image/gif" }],
      ["a larger file", { ...FILE, body: "hello world" }],
      ["a smaller file", { ...FILE, body: "hi" }],
    ])("refuses %s than the declared one", async (_, file) => {
      await expect(context.upload(await createUrl(), file)).resolves.toBe(
        false
      );

      await expect(context.storage.getMetadata(key)).resolves.toBeNull();
    });

    it("refuses an upload after the URL expires", async () => {
      const url = await createUrl(1);
      await context.expire(1);

      await expect(context.upload(url, FILE)).resolves.toBe(false);

      await expect(context.storage.getMetadata(key)).resolves.toBeNull();
    });

    it("has no metadata for a missing object", async () => {
      await expect(context.storage.getMetadata(key)).resolves.toBeNull();
    });

    it("deletes an object, and deleting it again does not fail", async () => {
      await context.upload(await createUrl(), FILE);

      await context.storage.delete(key);
      await expect(context.storage.delete(key)).resolves.toBeUndefined();

      await expect(context.storage.getMetadata(key)).resolves.toBeNull();
    });

    it("gives the same public URL every time, ending with the key", () => {
      const url = context.storage.getPublicUrl(key);

      expect(url.endsWith(`/${key}`)).toBe(true);
      expect(context.storage.getPublicUrl(key)).toBe(url);
    });
  });
};
