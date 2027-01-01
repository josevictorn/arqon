import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { right } from "@/shared/core/logic/either";
import { EnvModule } from "@/shared/infra/config/env.module";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { UnitOfWorkModule } from "@/shared/infra/database/unit-of-work.module";
import { MessagingModule } from "@/shared/infra/messaging/messaging.module";
import { widgetCreatedV1 } from "./support/event-contracts/widget-events.contract";
import { getTestSchema, withOwnerClient } from "./support/postgres";
import {
  SLOW_HANDLER_FINISHED,
  SLOW_HANDLER_STARTED,
  SlowWidgetConsumer,
} from "./support/slow-widget-consumer";

// Vitest runs from the repository root (where vitest.config.mts lives).
const ROOT = process.cwd();
const SWC = resolve(ROOT, "node_modules/.bin/swc");
const BOOT_TIMEOUT_MS = 60_000;

const listen = async (server: Server): Promise<number> => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
};

const freePort = async (): Promise<number> => {
  const server = createServer();
  const port = await listen(server);
  server.close();
  await once(server, "close");
  return port;
};

let buildDir = "";
const children: ChildProcess[] = [];

/** `src/` and the worker fixture, compiled with the layout of the repository. */
beforeAll(() => {
  buildDir = mkdtempSync(join(tmpdir(), "worker-process-"));
  execFileSync(
    SWC,
    [
      "src",
      "test/support",
      "--out-dir",
      buildDir,
      "--config-file",
      ".swcrc",
      // The i18n dictionaries (`assets` in nest-cli.json).
      "--copy-files",
      "--ignore",
      "**/*.spec.ts,**/*.int-spec.ts",
    ],
    { cwd: ROOT, stdio: "pipe" }
  );
}, BOOT_TIMEOUT_MS);

afterAll(() => {
  for (const child of children) {
    child.kill("SIGKILL");
  }
  rmSync(buildDir, { force: true, recursive: true });
});

interface WorkerProcess {
  readonly baseUrl: string;
  readonly child: ChildProcess;
  readonly events: () => unknown[];
  readonly stderr: () => string;
}

/** Runs `entry` like `pnpm start:worker`, against the stores of this file. */
const startWorker = async (
  entry: string,
  env: NodeJS.ProcessEnv = {}
): Promise<WorkerProcess> => {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ["--require", "./src/instrumentation.js", entry],
    {
      cwd: buildDir,
      env: {
        APP_NAME: "Acme Cloud",
        APP_SLUG: "acme-cloud",
        APP_WEB_URL: process.env.APP_WEB_URL,
        CORS_ORIGINS: "http://localhost:5173",
        DATABASE_URL: process.env.DATABASE_URL,
        JWT_KEY_ID: process.env.JWT_KEY_ID,
        JWT_PRIVATE_KEY: process.env.JWT_PRIVATE_KEY,
        JWT_PUBLIC_KEY: process.env.JWT_PUBLIC_KEY,
        LOG_LEVEL: "info",
        MAIL_FROM: process.env.MAIL_FROM,
        MFA_ENCRYPTION_KEY: process.env.MFA_ENCRYPTION_KEY,
        MONGODB_URI: process.env.MONGODB_URI,
        NODE_ENV: "test",
        NODE_PATH: resolve(ROOT, "node_modules"),
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
        PROCESS_ROLE: "worker",
        REDIS_KEY_NAMESPACE: process.env.REDIS_KEY_NAMESPACE,
        REDIS_URL: process.env.REDIS_URL,
        S3_ACCESS_KEY: process.env.S3_ACCESS_KEY,
        S3_BUCKET: process.env.S3_BUCKET,
        S3_PUBLIC_URL: process.env.S3_PUBLIC_URL,
        S3_REGION: process.env.S3_REGION,
        S3_SECRET_KEY: process.env.S3_SECRET_KEY,
        SMTP_HOST: process.env.SMTP_HOST,
        SMTP_PORT: process.env.SMTP_PORT,
        WORKER_PORT: String(port),
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  children.push(child);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  await vi.waitFor(
    () => expect(stdout + stderr).toContain("app.bootstrap.completed"),
    { interval: 100, timeout: BOOT_TIMEOUT_MS / 2 }
  );
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    child,
    events: () =>
      stdout
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => (JSON.parse(line) as { event?: string }).event),
    stderr: () => stderr,
  };
};

describe("main.worker (T4.03a)", () => {
  /** Raw OTLP trace bodies; protobuf keeps strings as plain UTF-8. */
  let traces = "";
  const collector = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.url === "/v1/traces") {
        traces += Buffer.concat(chunks).toString("latin1");
      }
      response.end();
    });
  });
  let worker: WorkerProcess;

  beforeAll(async () => {
    const collectorPort = await listen(collector);
    worker = await startWorker("src/main.worker.js", {
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collectorPort}`,
    });
  }, BOOT_TIMEOUT_MS);

  afterAll(() => {
    collector.close();
  });

  it("answers the probes and /metrics", async () => {
    const live = await fetch(`${worker.baseUrl}/health/live`);
    const ready = await fetch(`${worker.baseUrl}/health/ready`);
    const metrics = await fetch(`${worker.baseUrl}/metrics`);

    expect(live.status).toBe(200);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({
      checks: { mongodb: "up", postgres: "up", redis: "up" },
      status: "ok",
    });
    expect(metrics.status).toBe(200);
    const exposed = await metrics.text();
    expect(exposed).toContain("acme_cloud_process_cpu");
    expect(exposed).toContain("acme_cloud_event_deliveries_pending");
  });

  it.each(["/docs", "/docs/openapi.json", "/v1/organizations"])(
    "answers 404 Problem Details on %s",
    async (path) => {
      const response = await fetch(`${worker.baseUrl}${path}`);

      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain(
        "application/problem+json"
      );
    }
  );

  // Last on purpose: it ends the process the tests above talk to.
  it("shuts down gracefully on SIGTERM and exports spans as the worker", async () => {
    const exited = once(worker.child, "exit");
    worker.child.kill("SIGTERM");

    // `registerGracefulShutdown` re-raises the signal: no exit code.
    expect(await exited).toEqual([null, "SIGTERM"]);
    expect(worker.events()).toEqual(
      expect.arrayContaining([
        "app.shutdown.initiated",
        "app.shutdown.completed",
      ])
    );
    expect(worker.stderr()).toBe("");
    expect(traces).toContain("acme-cloud-worker");
    expect(traces).not.toContain("acme-cloud-api");
  }, 20_000);
});

describe("SIGTERM with a delivery in progress (T4.11c)", () => {
  /** What a Command does in the API: this process runs no worker. */
  const publish = async (): Promise<void> => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        EnvModule,
        RequestContextModule,
        PrismaModule,
        UnitOfWorkModule,
        MessagingModule,
      ],
      providers: [SlowWidgetConsumer],
    }).compile();
    await moduleRef.init();
    const uow = moduleRef.get(UnitOfWork);
    await moduleRef.get(AlsRequestContext).runAsSystem(() =>
      uow.execute(() => {
        uow.addIntegrationEvent(widgetCreatedV1, {
          aggregateId: UniqueEntityID.create().toString(),
          aggregateVersion: 1,
          payload: {
            organizationId: UniqueEntityID.create().toString(),
            title: "Widget",
          },
        });
        return Promise.resolve(right(undefined));
      })
    );
    await moduleRef.close();
  };

  const pendingDeliveries = () =>
    withOwnerClient(getTestSchema().migrationUrl, async (owner) => {
      const { rows } = await owner.query(
        "SELECT attempts, status FROM event_deliveries"
      );
      return rows;
    });

  it(
    "finishes the delivery before the stores close, then exits",
    async () => {
      const running = await startWorker("test/support/slow-worker.main.js", {
        // Only the notification can start the delivery in time.
        EVENT_WORKER_POLL_INTERVAL_MS: "60000",
        OTEL_SDK_DISABLED: "true",
      });
      await vi.waitFor(
        () => expect(running.events()).toContain("event.listener.connected"),
        { timeout: 5000 }
      );
      await publish();
      await vi.waitFor(
        () => expect(running.events()).toContain(SLOW_HANDLER_STARTED),
        { timeout: 5000 }
      );
      expect(await pendingDeliveries()).toHaveLength(1);

      const exited = once(running.child, "exit");
      running.child.kill("SIGTERM");

      // `registerGracefulShutdown` re-raises the signal: no exit code.
      expect(await exited).toEqual([null, "SIGTERM"]);
      expect(running.events().slice(-5)).toEqual([
        SLOW_HANDLER_STARTED,
        "app.shutdown.initiated",
        SLOW_HANDLER_FINISHED,
        "event.delivery.completed",
        "app.shutdown.completed",
      ]);
      // Its effect and `DELETE` committed: PostgreSQL was still open.
      expect(await pendingDeliveries()).toEqual([]);
      expect(running.stderr()).toBe("");
    },
    BOOT_TIMEOUT_MS
  );
});
