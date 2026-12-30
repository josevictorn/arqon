import { Registry } from "@prometheus-io/client";
import type pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import type { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import {
  EVENT_QUEUE_METRICS_FAILED_EVENT,
  EventQueueMetrics,
  QUEUE_STATE_TTL_MS,
} from "./event-queue.metrics";

const row = (consumer: string, pending: number, oldestPendingAge = 0) => ({
  consumer,
  failed: 1,
  oldestPendingAge,
  pending,
});

/** Registers its gauges in `metrics`; the tests only read the registry. */
const createMetrics = (
  ...args: ConstructorParameters<typeof EventQueueMetrics>
): EventQueueMetrics => new EventQueueMetrics(...args);

describe("EventQueueMetrics", () => {
  const transaction = vi.fn();
  const warn = vi.fn();
  let registry: Registry;

  beforeEach(() => {
    vi.useFakeTimers();
    transaction.mockReset().mockResolvedValue([]);
    warn.mockReset();
    registry = new Registry();
    createMetrics(
      { metrics: () => registry.metrics(), prefix: "acme_", registry },
      { rootClient: { $transaction: transaction } } as unknown as PrismaService,
      {
        consumerNames: () => ["a.one", "a.two"],
      } as unknown as IntegrationEventSubscriptions,
      { warn } as unknown as pino.Logger
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports 0 for a consumer without deliveries", async () => {
    transaction.mockResolvedValue([row("a.one", 3)]);

    const text = await registry.metrics();

    expect(text).toContain('acme_event_deliveries_pending{consumer="a.one"} 3');
    expect(text).toContain('acme_event_deliveries_pending{consumer="a.two"} 0');
    expect(text).not.toContain("unknown");
  });

  it("adds up the consumers that are not in the code as unknown", async () => {
    transaction.mockResolvedValue([row("b.old", 1, 10), row("b.older", 2, 90)]);

    const text = await registry.metrics();

    expect(text).toContain(
      'acme_event_deliveries_pending{consumer="unknown"} 3'
    );
    expect(text).toContain(
      'acme_event_deliveries_failed{consumer="unknown"} 2'
    );
    expect(text).toContain(
      'acme_event_delivery_oldest_pending_age_seconds{consumer="unknown"} 90'
    );
    expect(text).not.toContain("b.old");
  });

  it("shares one query among the gauges and the scrapes within the TTL", async () => {
    await Promise.all([registry.metrics(), registry.metrics()]);
    await registry.metrics();
    expect(transaction).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(QUEUE_STATE_TTL_MS);
    await registry.metrics();
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it("keeps the last values and warns once when the query fails", async () => {
    transaction.mockResolvedValueOnce([row("a.one", 3)]);
    await registry.metrics();
    vi.advanceTimersByTime(QUEUE_STATE_TTL_MS);
    const err = new Error("statement timeout");
    transaction.mockRejectedValueOnce(err);

    const text = await registry.metrics();

    expect(text).toContain('acme_event_deliveries_pending{consumer="a.one"} 3');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { err, event: EVENT_QUEUE_METRICS_FAILED_EVENT },
      expect.any(String)
    );
  });

  it("has no series before the first successful read", async () => {
    transaction.mockRejectedValue(new Error("down"));

    expect(await registry.metrics()).not.toContain("consumer=");
  });
});
