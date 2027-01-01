import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Global, Module } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";
import { ResilienceModule } from "@/shared/infra/resilience/resilience.module";
import {
  StorageGateway,
  StorageRequestRejectedError,
} from "./contracts/storage.gateway";
import { S3StorageAdapter } from "./providers/s3/s3-storage.adapter";
import { StorageIntegrationModule } from "./storage-integration.module";

const KEY = "avatars/user/file.png";
/** 1 attempt + 3 retries of the policy; more would mean the SDK retries too. */
const POLICY_ATTEMPTS = 4;

const testEnvModule = (endpoint: string) => {
  const env = new EnvService({
    APP_SLUG: "acme",
    CORS_ORIGINS: [] as string[],
    JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
    S3_ACCESS_KEY: "access",
    S3_BUCKET: "acme-files",
    S3_ENDPOINT: endpoint,
    S3_FORCE_PATH_STYLE: true,
    S3_PUBLIC_URL: "https://cdn.acme.test",
    S3_REGION: "us-east-1",
    S3_SECRET_KEY: "secret",
  } as Env);
  const providers = [
    { provide: EnvService, useValue: env },
    { provide: ROOT_LOGGER, useValue: pino({ level: "silent" }) },
    { provide: MetricsRegistry, useValue: new MetricsRegistry(env) },
  ];
  @Global()
  @Module({ exports: providers, providers })
  class TestEnvModule {}
  return TestEnvModule;
};

/** The adapter as the app builds it, against a local server that plays S3. */
describe("StorageIntegrationModule", () => {
  let server: Server;
  let status: number;
  let requests: string[];
  let moduleRef: TestingModule;
  let storage: StorageGateway;

  beforeEach(async () => {
    // Retry delays of 0 ms: real timers, fast test.
    vi.spyOn(Math, "random").mockReturnValue(0);
    requests = [];
    server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url?.split("?")[0]}`);
      response.writeHead(status).end();
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    moduleRef = await Test.createTestingModule({
      imports: [
        testEnvModule(`http://127.0.0.1:${port}`),
        ResilienceModule,
        StorageIntegrationModule,
      ],
    }).compile();
    await moduleRef.init();
    storage = moduleRef.get(StorageGateway);
  });

  afterEach(async () => {
    await moduleRef.close();
    if (server.listening) {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
    }
    vi.restoreAllMocks();
  });

  it("binds the gateway to the S3 adapter", () => {
    expect(storage).toBeInstanceOf(S3StorageAdapter);
  });

  it.each([429, 500, 503])(
    "retries HTTP %i, then reports it as transient",
    async (upstreamStatus) => {
      status = upstreamStatus;

      await expect(storage.getMetadata(KEY)).rejects.toMatchObject({
        name: "TransientIntegrationError",
        upstreamStatus,
      });

      expect(requests).toEqual(
        Array.from({ length: POLICY_ATTEMPTS }, () => `HEAD /acme-files/${KEY}`)
      );
    }
  );

  it.each(["getMetadata", "delete"] as const)(
    "does not retry a 403 of %s",
    async (method) => {
      status = 403;

      await expect(storage[method](KEY)).rejects.toBeInstanceOf(
        StorageRequestRejectedError
      );

      expect(requests).toHaveLength(1);
    }
  );

  it("reports an unreachable storage as a transient network error", async () => {
    await new Promise((resolve) => {
      server.close(resolve);
    });

    await expect(storage.delete(KEY)).rejects.toMatchObject({
      failure: "network",
      name: "TransientIntegrationError",
    });
  });

  it("signs the type and the size, without a request", async () => {
    const url = new URL(
      await storage.createUploadUrl({
        contentLength: 5,
        contentType: "image/png",
        expiresInSeconds: 300,
        key: KEY,
      })
    );

    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;content-type;host"
    );
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect([...url.searchParams.keys()].join()).not.toContain("checksum");
    expect(requests).toEqual([]);
  });

  it("builds the public URL with each segment of the key escaped", () => {
    expect(storage.getPublicUrl("avatars/a b/c?d.png")).toBe(
      "https://cdn.acme.test/avatars/a%20b/c%3Fd.png"
    );
  });
});
