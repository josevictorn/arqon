import type { INestApplicationContext } from "@nestjs/common";
import { Registry } from "@prometheus-io/client";
import type pino from "pino";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import { EnvService } from "@/shared/infra/config/env.service";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { PrismaUnitOfWork } from "@/shared/infra/database/prisma/prisma-unit-of-work";
import { EventDeliveryExecutor } from "@/shared/infra/messaging/delivery/event-delivery.executor";
import { EventDeliveryMetrics } from "@/shared/infra/messaging/delivery/event-delivery.metrics";
import { EventDeliveryQueue } from "@/shared/infra/messaging/delivery/event-delivery.queue";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { getTestSchema, withOwnerClient } from "./postgres";

const DEFAULT_MAX_ROUNDS = 1000;

/** Metrics nobody scrapes: the `/metrics` of the app does not change. */
const unscrapedMetrics = (): EventDeliveryMetrics => {
  const registry = new Registry();
  return new EventDeliveryMetrics({
    metrics: () => registry.metrics(),
    prefix: "",
    registry,
  });
};

export interface DrainEventDeliveriesOptions {
  /** One round runs one delivery. Beyond it, assume a cycle of events. */
  readonly maxRounds?: number;
  /** Retries failed deliveries at once instead of leaving them in backoff. */
  readonly skipBackoff?: boolean;
}

/**
 * Runs the due event deliveries in this process, one at a time, until none is
 * left (T4.11b): a deterministic stand-in for the `EventDeliveryWorker`. Works
 * without the `WorkersModule`; do not call it while a worker runs on the same
 * schema. It writes the same canonical lines, so the app needs the
 * `LoggingModule`. Without `skipBackoff`, a failed delivery is tried once.
 *
 * @returns how many attempts ran.
 * @throws Error after `maxRounds` attempts with deliveries still due.
 */
export const drainEventDeliveries = async (
  app: INestApplicationContext,
  {
    maxRounds = DEFAULT_MAX_ROUNDS,
    skipBackoff = false,
  }: DrainEventDeliveriesOptions = {}
): Promise<number> => {
  const env = app.get(EnvService);
  const subscriptions = app.get(IntegrationEventSubscriptions);
  const queue = new EventDeliveryQueue(app.get(PrismaService), env);
  const executor = new EventDeliveryExecutor(
    queue,
    subscriptions,
    app.get(PrismaUnitOfWork),
    app.get(AlsRequestContext),
    env,
    app.get<pino.Logger>(ROOT_LOGGER, { strict: false }),
    unscrapedMetrics()
  );

  return await withOwnerClient(getTestSchema().migrationUrl, async (owner) => {
    // A new delivery is always made due: its `next_attempt_at` comes from the
    // clock of this process, which may be ahead of PostgreSQL's.
    const claimNext = async () => {
      await owner.query(
        `UPDATE event_deliveries SET next_attempt_at = now()
          WHERE status = 'PENDING' AND next_attempt_at > now()
            AND (attempts = 0 OR $1)`,
        [skipBackoff]
      );
      return queue.claim(subscriptions.consumerNames());
    };

    let rounds = 0;
    let delivery = await claimNext();
    while (delivery !== null) {
      if (rounds === maxRounds) {
        throw new Error(
          `drainEventDeliveries: deliveries still due after ${maxRounds} rounds (last: ${delivery.eventName} → ${delivery.consumer}). Do the handlers write events in a cycle?`
        );
      }
      rounds += 1;
      // biome-ignore lint/performance/noAwaitInLoops: one delivery at a time, in order.
      await executor.execute(delivery);
      delivery = await claimNext();
    }
    return rounds;
  });
};
