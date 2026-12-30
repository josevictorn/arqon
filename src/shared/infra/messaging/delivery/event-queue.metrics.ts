import { Inject, Injectable } from "@nestjs/common";
import { Gauge } from "@prometheus-io/client";
import type pino from "pino";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";

/** Names without the `APP_SLUG` prefix: there is no OTel semconv for them. */
export const EVENT_QUEUE_METRIC_NAMES = {
  failed: "event_deliveries_failed",
  oldestPendingAge: "event_delivery_oldest_pending_age_seconds",
  pending: "event_deliveries_pending",
} as const;

/** The state of the queue could not be read: the gauges keep the last values. */
export const EVENT_QUEUE_METRICS_FAILED_EVENT = "event.queue_metrics.failed";

/** Deliveries of consumers that are no longer in the code. */
export const UNKNOWN_CONSUMER = "unknown";

/** Scrapes within it share one query, however many Prometheus there are. */
export const QUEUE_STATE_TTL_MS = 5000;
const QUERY_TIMEOUT_MS = 2000;
/** Lets PostgreSQL cancel the query before Prisma gives the transaction up. */
const TRANSACTION_MARGIN_MS = 500;

interface ConsumerQueueState {
  readonly failed: number;
  readonly oldestPendingAge: number;
  readonly pending: number;
}

interface QueueStateRow extends ConsumerQueueState {
  readonly consumer: string;
}

const EMPTY: ConsumerQueueState = {
  failed: 0,
  oldestPendingAge: 0,
  pending: 0,
};

/**
 * One entry per registered consumer, also when it has no deliveries. Names
 * that only the database knows add up in `unknown`, never a new series.
 */
const byKnownConsumer = (
  rows: readonly QueueStateRow[],
  consumers: readonly string[]
): ReadonlyMap<string, ConsumerQueueState> => {
  const states = new Map(consumers.map((name) => [name, EMPTY]));
  const known = new Set(consumers);
  for (const row of rows) {
    const consumer = known.has(row.consumer) ? row.consumer : UNKNOWN_CONSUMER;
    const state = states.get(consumer) ?? EMPTY;
    states.set(consumer, {
      failed: state.failed + row.failed,
      oldestPendingAge: Math.max(state.oldestPendingAge, row.oldestPendingAge),
      pending: state.pending + row.pending,
    });
  }
  return states;
};

/**
 * State of `event_deliveries` per consumer (T4.12a), read when `/metrics` is
 * scraped. The table is shared: every process with the `WorkersModule` reports
 * the same values, so aggregate them with `max`, never `sum`.
 */
@Injectable()
export class EventQueueMetrics {
  private loading: Promise<void> | undefined;
  private reloadAt = 0;
  /** Empty until the first successful read: no series rather than a false 0. */
  private states: ReadonlyMap<string, ConsumerQueueState> = new Map();

  constructor(
    metrics: MetricsRegistry,
    private readonly prisma: PrismaService,
    private readonly subscriptions: IntegrationEventSubscriptions,
    @Inject(ROOT_LOGGER) private readonly logger: pino.Logger
  ) {
    this.createGauge(
      metrics,
      "pending",
      "Event deliveries waiting to complete, including the ones in backoff or in progress."
    );
    this.createGauge(
      metrics,
      "oldestPendingAge",
      "Age of the oldest event with a pending delivery; 0 when there is none."
    );
    this.createGauge(
      metrics,
      "failed",
      "Event deliveries that gave up (FAILED) and wait for a redrive."
    );
  }

  private createGauge(
    metrics: MetricsRegistry,
    field: keyof ConsumerQueueState,
    help: string
  ): void {
    const gauge: Gauge<"consumer"> = new Gauge({
      collect: async () => {
        await this.refresh();
        gauge.reset();
        for (const [consumer, state] of this.states) {
          gauge.set({ consumer }, state[field]);
        }
      },
      help,
      labelNames: ["consumer"],
      name: `${metrics.prefix}${EVENT_QUEUE_METRIC_NAMES[field]}`,
      registers: [metrics.registry],
    });
  }

  /** Never rejects: a slow or failed query must not take `/metrics` down. */
  private async refresh(): Promise<void> {
    if (this.loading === undefined && Date.now() < this.reloadAt) {
      return;
    }
    this.loading ??= this.load();
    await this.loading;
  }

  private async load(): Promise<void> {
    try {
      this.states = byKnownConsumer(
        await this.query(),
        this.subscriptions.consumerNames()
      );
    } catch (error) {
      this.logger.warn(
        { err: error, event: EVENT_QUEUE_METRICS_FAILED_EVENT },
        "Could not read the state of the event queue"
      );
    } finally {
      // Also after a failure: do not insist on a database in trouble.
      this.reloadAt = Date.now() + QUEUE_STATE_TTL_MS;
      this.loading = undefined;
    }
  }

  /** The age counts from the event (`occurred_at`), not from the last attempt. */
  private query(): Promise<QueueStateRow[]> {
    return this.prisma.rootClient.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('statement_timeout', ${String(QUERY_TIMEOUT_MS)}, true)`;
        return tx.$queryRaw<QueueStateRow[]>`
          SELECT delivery.consumer,
                 (count(*) FILTER (WHERE delivery.status = 'PENDING'))::int
                   AS pending,
                 (count(*) FILTER (WHERE delivery.status = 'FAILED'))::int
                   AS failed,
                 greatest(
                   coalesce(
                     extract(epoch FROM now() - min(event.occurred_at)
                       FILTER (WHERE delivery.status = 'PENDING')),
                     0
                   ),
                   0
                 )::double precision AS "oldestPendingAge"
            FROM event_deliveries AS delivery
            JOIN outbox_events AS event ON event.id = delivery.event_id
           GROUP BY delivery.consumer`;
      },
      {
        maxWait: QUERY_TIMEOUT_MS,
        timeout: QUERY_TIMEOUT_MS + TRANSACTION_MARGIN_MS,
      }
    );
  }
}
