import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EnvService } from "@/shared/infra/config/env.service";
import {
  InvalidEnvError,
  parseProcessEnv,
} from "@/shared/infra/config/load-env";
import {
  describeStorageGatewayContract,
  type StorageUpload,
} from "@/test/contracts/storage-gateway.contract";
import { S3StorageAdapter } from "./s3-storage.adapter";

const FILE: StorageUpload = { body: "hello", contentType: "image/png" };
/** Past the last second of the URL, whatever the rounding of the storage. */
const EXPIRY_MARGIN_MS = 1500;
/** Prefix of this file: tests run side by side in one bucket. */
const TEST_PREFIX = `test-${randomUUID()}`;

let storage: S3StorageAdapter;
const usedKeys: string[] = [];

const newKeyUnder = (prefix: string): string => {
  const key = `${prefix}${TEST_PREFIX}/${randomUUID()}.png`;
  usedKeys.push(key);
  return key;
};

const upload = async (url: string, file: StorageUpload): Promise<boolean> => {
  const response = await fetch(url, {
    body: file.body,
    headers: { "content-type": file.contentType },
    method: "PUT",
  });
  await response.body?.cancel();
  return response.ok;
};

beforeAll(() => {
  const env = parseProcessEnv().fold(
    (issues) => {
      throw new InvalidEnvError(issues);
    },
    (value) => value
  );
  storage = new S3StorageAdapter(new EnvService(env));
});

afterAll(async () => {
  await Promise.all(usedKeys.map((key) => storage.delete(key)));
  storage.onModuleDestroy();
});

describeStorageGatewayContract("S3StorageAdapter", () => ({
  expire: (seconds) => sleep(seconds * 1000 + EXPIRY_MARGIN_MS),
  newKey: () => newKeyUnder("avatars/"),
  storage,
  upload,
}));

describe("anonymous read (ADR-0045)", () => {
  const readAfterUpload = async (key: string): Promise<Response> => {
    const url = await storage.createUploadUrl({
      contentLength: FILE.body.length,
      contentType: FILE.contentType,
      expiresInSeconds: 60,
      key,
    });
    await expect(upload(url, FILE)).resolves.toBe(true);
    return fetch(storage.getPublicUrl(key));
  };

  it("serves an object under avatars/ at its public URL", async () => {
    const response = await readAfterUpload(newKeyUnder("avatars/"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    await expect(response.text()).resolves.toBe(FILE.body);
  });

  it("refuses an object under any other prefix", async () => {
    const response = await readAfterUpload(newKeyUnder(""));

    expect(response.status).toBe(403);
    await response.body?.cancel();
  });
});
