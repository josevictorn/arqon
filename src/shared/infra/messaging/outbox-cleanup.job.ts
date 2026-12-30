import { setTimeout as sleep } from "node:timers/promises";
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import type pino from "pino";
import { EnvService } from "@/shared/infra/config/env.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";

/** Only when a cycle deleted something. */
export const OUTBOX_CLEANUP_COMPLETED_EVENT = "outbox.cleanup.completed";
/** The next cycle tries again. */
export const OUTBOX_CLEANUP_FAILED_EVENT = "outbox.cleanup.failed";

export const OUTBOX_CLEANUP_INTERVAL_MS = 3_600_000;
/** Rows per `DELETE`: short transactions, so nobody waits long for a lock. */
export const OUTBOX_CLEANUP_BATCH_SIZE = 1000;

/**
 * Deletes the events older than `OUTBOX_RETENTION_DAYS` that have no delivery
 * left (ADR-0039, items 1 and 9), at boot and then every hour. Every worker
 * runs it: `SKIP LOCKED` gives each one different rows.
 */
@Injectable()
export class OutboxCleanupJob
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly retentionDays: number;
  private running: Promise<void> = Promise.resolve();
  private readonly stopping = new AbortController();

  constructor(
    private readonly prisma: PrismaService,
    env: EnvService,
    @Inject(ROOT_LOGGER) private readonly logger: pino.Logger
  ) {
    this.retentionDays = env.get("OUTBOX_RETENTION_DAYS");
  }

  /** Does not wait: a long first cleanup must not hold the boot. */
  onApplicationBootstrap(): void {
    this.running = this.loop();
  }

  /** Waits only for the batch in progress; the stores close after this. */
  async onModuleDestroy(): Promise<void> {
    this.stopping.abort();
    await this.running;
  }

  /** Deletes batch after batch until an incomplete one. Returns the total. */
  async clean(): Promise<number> {
    let total = 0;
    let deleted = OUTBOX_CLEANUP_BATCH_SIZE;
    while (
      deleted === OUTBOX_CLEANUP_BATCH_SIZE &&
      !this.stopping.signal.aborted
    ) {
      // biome-ignore lint/performance/noAwaitInLoops: one short transaction at a time.
      deleted = await this.deleteBatch();
      total += deleted;
    }
    return total;
  }

  /**
   * `AS MATERIALIZED`: the subquery runs exactly once, so `LIMIT` holds. An
   * event and its deliveries commit together, so an event seen here without
   * deliveries never gets one; the `RESTRICT` foreign key backs that up.
   */
  private deleteBatch(): Promise<number> {
    return this.prisma.rootClient.$executeRaw`
      WITH expired AS MATERIALIZED (
        SELECT event.id
          FROM outbox_events AS event
         WHERE event.occurred_at
                 < now() - make_interval(days => ${this.retentionDays}::int)
           AND NOT EXISTS (
                 SELECT 1
                   FROM event_deliveries AS delivery
                  WHERE delivery.event_id = event.id
               )
         ORDER BY event.occurred_at
         LIMIT ${OUTBOX_CLEANUP_BATCH_SIZE}::int
           FOR UPDATE OF event SKIP LOCKED
      )
      DELETE FROM outbox_events AS event
       USING expired
       WHERE event.id = expired.id`;
  }

  private async loop(): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      // biome-ignore lint/performance/noAwaitInLoops: one cycle at a time.
      await this.cycle();
      // Rejects only when `onModuleDestroy` ends the wait.
      await sleep(OUTBOX_CLEANUP_INTERVAL_MS, undefined, { signal }).catch(
        () => undefined
      );
    }
  }

  /** Never rejects: a failed cycle ends the cycle, not the process. */
  private async cycle(): Promise<void> {
    const startedAt = performance.now();
    try {
      const deleted = await this.clean();
      if (deleted > 0) {
        this.logger.info(
          {
            deleted,
            durationMs: Math.round(performance.now() - startedAt),
            event: OUTBOX_CLEANUP_COMPLETED_EVENT,
          },
          "Outbox cleanup completed"
        );
      }
    } catch (error) {
      this.logger.error(
        { err: error, event: OUTBOX_CLEANUP_FAILED_EVENT },
        "Outbox cleanup failed"
      );
    }
  }
}
