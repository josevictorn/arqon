import type pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import type { EnvService } from "@/shared/infra/config/env.service";
import type { EventDeliveryExecutor } from "./event-delivery.executor";
import type {
  ClaimedDelivery,
  EventDeliveryQueue,
} from "./event-delivery.queue";
import {
  EVENT_WORKER_FAILED_EVENT,
  EventDeliveryWorker,
} from "./event-delivery.worker";

const HOUR_MS = 3_600_000;
const CONSUMERS = ["testing.a", "testing.b"];

const delivery = (id: string): ClaimedDelivery => ({
  attempts: 1,
  consumer: "testing.a",
  envelope: {},
  eventId: id,
  eventName: "testing.probe.created.v1",
  id,
  orderingKey: id,
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("EventDeliveryWorker", () => {
  let worker: EventDeliveryWorker | undefined;

  const start = ({
    concurrency = 1,
    execute = () => Promise.resolve(),
    pending = [],
    pollIntervalMs = HOUR_MS,
    stopTimeoutMs = HOUR_MS,
  }: {
    concurrency?: number;
    execute?: (claimed: ClaimedDelivery) => Promise<void>;
    pending?: ClaimedDelivery[];
    pollIntervalMs?: number;
    stopTimeoutMs?: number;
  }) => {
    const claim = vi.fn((_consumers: readonly string[]) =>
      Promise.resolve(pending.shift() ?? null)
    );
    const executed: string[] = [];
    const error = vi.fn();
    const env: Record<string, number> = {
      EVENT_HANDLER_TIMEOUT_MS: stopTimeoutMs,
      EVENT_WORKER_CONCURRENCY: concurrency,
      EVENT_WORKER_POLL_INTERVAL_MS: pollIntervalMs,
    };
    worker = new EventDeliveryWorker(
      { claim } as unknown as EventDeliveryQueue,
      {
        execute: (claimed: ClaimedDelivery) => {
          executed.push(claimed.id);
          return execute(claimed);
        },
      } as unknown as EventDeliveryExecutor,
      {
        consumerNames: () => CONSUMERS,
      } as unknown as IntegrationEventSubscriptions,
      { get: (key: string) => env[key] } as unknown as EnvService,
      { error } as unknown as pino.Logger
    );
    worker.onApplicationBootstrap();
    return { claim, error, executed, worker };
  };

  afterEach(async () => {
    await worker?.stop();
    worker = undefined;
  });

  it("empties the queue at boot, claiming only the known consumers", async () => {
    const { claim, executed } = start({
      pending: [delivery("1"), delivery("2")],
    });

    await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(3));

    expect(executed).toEqual(["1", "2"]);
    expect(claim).toHaveBeenCalledWith(CONSUMERS);
  });

  it("looks again after the poll interval", async () => {
    const pending: ClaimedDelivery[] = [];
    const { claim, executed } = start({ pending, pollIntervalMs: 5 });
    await vi.waitFor(() => expect(claim).toHaveBeenCalled());

    pending.push(delivery("later"));

    await vi.waitFor(() => expect(executed).toEqual(["later"]));
  });

  it("runs EVENT_WORKER_CONCURRENCY deliveries at once", async () => {
    const releases: (() => void)[] = [];
    const { executed } = start({
      concurrency: 2,
      execute: () => new Promise((resolve) => releases.push(resolve)),
      pending: [delivery("1"), delivery("2"), delivery("3")],
    });

    await vi.waitFor(() => expect(executed).toEqual(["1", "2"]));
    await new Promise((resolve) => setImmediate(resolve));
    expect(executed).toHaveLength(2);

    releases[0]?.();
    await vi.waitFor(() => expect(executed).toEqual(["1", "2", "3"]));
    for (const release of releases) {
      release();
    }
  });

  it("logs an unexpected error and goes on in the next round", async () => {
    const boom = new Error("queue is down");
    const { error, executed } = start({
      execute: ({ id }) =>
        id === "1" ? Promise.reject(boom) : Promise.resolve(),
      pending: [delivery("1"), delivery("2")],
      pollIntervalMs: 5,
    });

    await vi.waitFor(() => expect(executed).toEqual(["1", "2"]));

    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      { err: boom, event: EVENT_WORKER_FAILED_EVENT },
      expect.any(String)
    );
  });

  it("stop() waits for the delivery in progress and takes no other", async () => {
    let release: () => void = () => undefined;
    const { executed, worker: running } = start({
      execute: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      pending: [delivery("1"), delivery("2")],
    });
    await vi.waitFor(() => expect(executed).toEqual(["1"]));

    const stopped = vi.fn();
    const stopping = running.stop().then(stopped);
    await new Promise((resolve) => setImmediate(resolve));
    expect(stopped).not.toHaveBeenCalled();

    release();
    await stopping;
    expect(executed).toEqual(["1"]);
  });

  it("wake() ends the wait of an idle loop", async () => {
    const pending: ClaimedDelivery[] = [];
    const { claim, executed, worker: idle } = start({ pending });
    await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(1));
    await settle();

    pending.push(delivery("new"));
    idle.wake();

    await vi.waitFor(() => expect(executed).toEqual(["new"]));
  });

  it("many wake() during a round add a single round", async () => {
    let release: () => void = () => undefined;
    const {
      claim,
      executed,
      worker: busy,
    } = start({
      execute: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      pending: [delivery("1")],
    });
    await vi.waitFor(() => expect(executed).toEqual(["1"]));

    for (let count = 0; count < 50; count += 1) {
      busy.wake();
    }
    release();

    // The delivery, the empty claim that ends its round and the extra round.
    await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(3));
    await settle();
    expect(claim).toHaveBeenCalledTimes(3);
  });

  it("stop() abandons a delivery that outlives EVENT_HANDLER_TIMEOUT_MS", async () => {
    let release: () => void = () => undefined;
    const { executed, worker: stuck } = start({
      execute: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
      pending: [delivery("1"), delivery("2")],
      stopTimeoutMs: 20,
    });
    await vi.waitFor(() => expect(executed).toEqual(["1"]));

    await stuck.stop();

    release();
    await settle();
    expect(executed).toEqual(["1"]);
  });

  it("stop() interrupts the wait between rounds", async () => {
    const { claim, worker: idle } = start({ pollIntervalMs: HOUR_MS });
    await vi.waitFor(() => expect(claim).toHaveBeenCalled());

    await expect(idle.stop()).resolves.toBeUndefined();
  });
});
