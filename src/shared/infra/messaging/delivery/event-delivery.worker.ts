import { setTimeout as sleep } from "node:timers/promises";
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import type pino from "pino";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import { EnvService } from "@/shared/infra/config/env.service";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { EventDeliveryExecutor } from "./event-delivery.executor";
import { EventDeliveryQueue } from "./event-delivery.queue";

/** Unexpected error of a loop, e.g. PostgreSQL is down. */
export const EVENT_WORKER_FAILED_EVENT = "event.worker.failed";

/**
 * Runs the due deliveries in the background (ADR-0039, item 5):
 * `EVENT_WORKER_CONCURRENCY` independent loops, each one delivery at a time.
 * A loop empties the queue and then waits `EVENT_WORKER_POLL_INTERVAL_MS`.
 */
@Injectable()
export class EventDeliveryWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly concurrency: number;
  private loops: readonly Promise<void>[] = [];
  private readonly pollIntervalMs: number;
  private readonly stopping = new AbortController();

  constructor(
    private readonly queue: EventDeliveryQueue,
    private readonly executor: EventDeliveryExecutor,
    private readonly subscriptions: IntegrationEventSubscriptions,
    env: EnvService,
    @Inject(ROOT_LOGGER) private readonly logger: pino.Logger
  ) {
    this.concurrency = env.get("EVENT_WORKER_CONCURRENCY");
    this.pollIntervalMs = env.get("EVENT_WORKER_POLL_INTERVAL_MS");
  }

  /** The consumers are known by now (`onModuleInit`). */
  onApplicationBootstrap(): void {
    this.loops = Array.from({ length: this.concurrency }, () => this.loop());
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  /** Takes no more deliveries and waits for the ones in progress. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await Promise.all(this.loops);
  }

  private async loop(): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      // biome-ignore lint/performance/noAwaitInLoops: a loop runs one delivery at a time.
      await this.emptyQueue(signal);
      // Rejects only when `stop()` aborts the wait.
      await sleep(this.pollIntervalMs, undefined, { signal }).catch(
        () => undefined
      );
    }
  }

  /** Never rejects: an unexpected error ends the round, not the process. */
  private async emptyQueue(signal: AbortSignal): Promise<void> {
    try {
      const consumers = this.subscriptions.consumerNames();
      while (!signal.aborted) {
        // biome-ignore lint/performance/noAwaitInLoops: a loop runs one delivery at a time.
        const delivery = await this.queue.claim(consumers);
        if (delivery === null) {
          return;
        }
        await this.executor.execute(delivery);
      }
    } catch (error) {
      this.logger.error(
        { err: error, event: EVENT_WORKER_FAILED_EVENT },
        "Event delivery round failed"
      );
    }
  }
}
