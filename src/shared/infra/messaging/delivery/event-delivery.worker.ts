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
 * A loop empties the queue and then waits for `wake()` or, at the latest,
 * `EVENT_WORKER_POLL_INTERVAL_MS`.
 */
@Injectable()
export class EventDeliveryWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  /** Aborted by `wake()`, which puts a new one in its place. */
  private alarm = new AbortController();
  private readonly concurrency: number;
  private loops: readonly Promise<void>[] = [];
  private readonly pollIntervalMs: number;
  private stopped: Promise<void> | undefined;
  private readonly stopping = new AbortController();
  private readonly stopTimeoutMs: number;

  constructor(
    private readonly queue: EventDeliveryQueue,
    private readonly executor: EventDeliveryExecutor,
    private readonly subscriptions: IntegrationEventSubscriptions,
    env: EnvService,
    @Inject(ROOT_LOGGER) private readonly logger: pino.Logger
  ) {
    this.concurrency = env.get("EVENT_WORKER_CONCURRENCY");
    this.pollIntervalMs = env.get("EVENT_WORKER_POLL_INTERVAL_MS");
    this.stopTimeoutMs = env.get("EVENT_HANDLER_TIMEOUT_MS");
  }

  /** The consumers are known by now (`onModuleInit`). */
  onApplicationBootstrap(): void {
    this.loops = Array.from({ length: this.concurrency }, () => this.loop());
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  /**
   * There may be new deliveries: ends the wait of the idle loops. A busy loop
   * looks once more after its round, however many calls it got meanwhile.
   */
  wake(): void {
    const { alarm } = this;
    this.alarm = new AbortController();
    alarm.abort();
  }

  /**
   * Takes no more deliveries and waits for the ones in progress, up to
   * `EVENT_HANDLER_TIMEOUT_MS`. One that takes longer is abandoned: its lease
   * expires and it is claimed again. Every call returns the same promise.
   */
  stop(): Promise<void> {
    this.stopped ??= this.finish();
    return this.stopped;
  }

  private async finish(): Promise<void> {
    this.stopping.abort();
    this.wake();
    const deadline = new AbortController();
    await Promise.race([
      Promise.all(this.loops),
      sleep(this.stopTimeoutMs, undefined, { signal: deadline.signal }).catch(
        () => undefined
      ),
    ]);
    deadline.abort();
  }

  private async loop(): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      // Taken before the round: a `wake()` during it skips the wait below.
      const { signal: alarm } = this.alarm;
      // biome-ignore lint/performance/noAwaitInLoops: a loop runs one delivery at a time.
      await this.emptyQueue(signal);
      // Rejects only when `wake()` ends the wait.
      await sleep(this.pollIntervalMs, undefined, { signal: alarm }).catch(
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
