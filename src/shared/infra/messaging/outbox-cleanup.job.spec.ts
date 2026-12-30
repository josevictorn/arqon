import type pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvService } from "@/shared/infra/config/env.service";
import type { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import {
  OUTBOX_CLEANUP_BATCH_SIZE,
  OUTBOX_CLEANUP_COMPLETED_EVENT,
  OUTBOX_CLEANUP_FAILED_EVENT,
  OUTBOX_CLEANUP_INTERVAL_MS,
  OutboxCleanupJob,
} from "./outbox-cleanup.job";

// The wait of the job: `node:timers/promises` is out of reach of fake timers.
const { waits } = vi.hoisted(() => ({
  waits: [] as { ms: number; end: () => void }[],
}));
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number, _value: unknown, options: { signal: AbortSignal }) =>
    new Promise<void>((resolve, reject) => {
      if (options.signal.aborted) {
        reject(new Error("aborted"));
        return;
      }
      options.signal.addEventListener("abort", () =>
        reject(new Error("aborted"))
      );
      waits.push({ end: resolve, ms });
    }),
}));

describe("OutboxCleanupJob", () => {
  const deleteBatch = vi.fn<() => Promise<number>>();
  const info = vi.fn();
  const error = vi.fn();
  let job: OutboxCleanupJob;

  beforeEach(() => {
    waits.length = 0;
    vi.resetAllMocks();
    deleteBatch.mockResolvedValue(0);
    job = new OutboxCleanupJob(
      { rootClient: { $executeRaw: deleteBatch } } as unknown as PrismaService,
      { get: () => 7 } as unknown as EnvService,
      { error, info } as unknown as pino.Logger
    );
  });

  afterEach(() => job.onModuleDestroy());

  const cycles = (count: number) =>
    vi.waitFor(() => expect(waits).toHaveLength(count));

  it("cleans at boot, batch after batch, and logs the total once", async () => {
    deleteBatch
      .mockResolvedValueOnce(OUTBOX_CLEANUP_BATCH_SIZE)
      .mockResolvedValueOnce(3);

    job.onApplicationBootstrap();
    await cycles(1);

    expect(deleteBatch).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledExactlyOnceWith(
      {
        deleted: OUTBOX_CLEANUP_BATCH_SIZE + 3,
        durationMs: expect.any(Number),
        event: OUTBOX_CLEANUP_COMPLETED_EVENT,
      },
      expect.any(String)
    );
    expect(waits[0]?.ms).toBe(OUTBOX_CLEANUP_INTERVAL_MS);
  });

  it("logs nothing when there was nothing to delete", async () => {
    job.onApplicationBootstrap();
    await cycles(1);

    expect(info).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("logs a failure and tries again in the next cycle", async () => {
    const boom = new Error("PostgreSQL is down");
    deleteBatch.mockRejectedValueOnce(boom).mockResolvedValueOnce(1);

    job.onApplicationBootstrap();
    await cycles(1);
    expect(error).toHaveBeenCalledExactlyOnceWith(
      { err: boom, event: OUTBOX_CLEANUP_FAILED_EVENT },
      expect.any(String)
    );

    waits[0]?.end();
    await cycles(2);
    expect(info).toHaveBeenCalledOnce();
  });

  it("on shutdown, waits for the batch in progress and starts no other", async () => {
    let finishBatch: (deleted: number) => void = () => undefined;
    deleteBatch.mockReturnValueOnce(
      new Promise((resolve) => {
        finishBatch = resolve;
      })
    );
    job.onApplicationBootstrap();
    let stopped = false;
    const stopping = job.onModuleDestroy().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(stopped).toBe(false);

    finishBatch(OUTBOX_CLEANUP_BATCH_SIZE);
    await stopping;

    expect(deleteBatch).toHaveBeenCalledOnce();
  });
});
