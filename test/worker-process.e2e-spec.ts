import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

/**
 * The real worker: `src/` compiled in `os.tmpdir()` and run like
 * `pnpm start:worker`, against the stores of this file.
 */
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
  let buildDir = "";
  let baseUrl = "";
  let stdout = "";
  let stderr = "";
  let worker: ChildProcess | undefined;

  const events = (): unknown[] =>
    stdout
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => (JSON.parse(line) as { event?: string }).event);

  beforeAll(async () => {
    buildDir = mkdtempSync(join(tmpdir(), "worker-process-"));
    execFileSync(
      SWC,
      [
        "src",
        "--out-dir",
        buildDir,
        "--config-file",
        ".swcrc",
        "--strip-leading-paths",
        // The i18n dictionaries (`assets` in nest-cli.json).
        "--copy-files",
        "--ignore",
        "**/*.spec.ts,**/*.int-spec.ts",
      ],
      { cwd: ROOT, stdio: "pipe" }
    );
    const collectorPort = await listen(collector);
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;

    worker = spawn(
      process.execPath,
      ["--require", "./instrumentation.js", "main.worker.js"],
      {
        cwd: buildDir,
        env: {
          APP_NAME: "Acme Cloud",
          APP_SLUG: "acme-cloud",
          CORS_ORIGINS: "http://localhost:5173",
          DATABASE_URL: process.env.DATABASE_URL,
          LOG_LEVEL: "info",
          MONGODB_URI: process.env.MONGODB_URI,
          NODE_ENV: "test",
          NODE_PATH: resolve(ROOT, "node_modules"),
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collectorPort}`,
          PROCESS_ROLE: "worker",
          REDIS_KEY_NAMESPACE: process.env.REDIS_KEY_NAMESPACE,
          REDIS_URL: process.env.REDIS_URL,
          WORKER_PORT: String(port),
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    worker.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    worker.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    await vi.waitFor(
      () => expect(stdout + stderr).toContain("app.bootstrap.completed"),
      { interval: 100, timeout: BOOT_TIMEOUT_MS / 2 }
    );
  }, BOOT_TIMEOUT_MS);

  afterAll(() => {
    worker?.kill("SIGKILL");
    collector.close();
    rmSync(buildDir, { force: true, recursive: true });
  });

  it("answers the probes and /metrics", async () => {
    const live = await fetch(`${baseUrl}/health/live`);
    const ready = await fetch(`${baseUrl}/health/ready`);
    const metrics = await fetch(`${baseUrl}/metrics`);

    expect(live.status).toBe(200);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({
      checks: { mongodb: "up", postgres: "up", redis: "up" },
      status: "ok",
    });
    expect(metrics.status).toBe(200);
    expect(await metrics.text()).toContain("acme_cloud_process_cpu");
  });

  it.each(["/docs", "/docs/openapi.json", "/v1/organizations"])(
    "answers 404 Problem Details on %s",
    async (path) => {
      const response = await fetch(`${baseUrl}${path}`);

      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain(
        "application/problem+json"
      );
    }
  );

  // Last on purpose: it ends the process the tests above talk to.
  it("shuts down gracefully on SIGTERM and exports spans as the worker", async () => {
    if (worker === undefined) {
      throw new Error("The worker did not start");
    }
    const exited = once(worker, "exit");
    worker.kill("SIGTERM");

    // `registerGracefulShutdown` re-raises the signal: no exit code.
    expect(await exited).toEqual([null, "SIGTERM"]);
    expect(events()).toEqual(
      expect.arrayContaining([
        "app.shutdown.initiated",
        "app.shutdown.completed",
      ])
    );
    expect(stderr).toBe("");
    expect(traces).toContain("acme-cloud-worker");
    expect(traces).not.toContain("acme-cloud-api");
  }, 20_000);
});
