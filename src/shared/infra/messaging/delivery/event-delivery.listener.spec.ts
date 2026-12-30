import { EventEmitter } from "node:events";
import type pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvService } from "@/shared/infra/config/env.service";
import {
  EventDeliveryListener,
  LISTENER_CONNECTED_EVENT,
  LISTENER_DISCONNECTED_EVENT,
} from "./event-delivery.listener";
import type { EventDeliveryWorker } from "./event-delivery.worker";

const { clients, connect } = vi.hoisted(() => ({
  clients: [] as FakeClient[],
  connect: vi.fn<() => Promise<void>>(),
}));

interface FakeClient extends EventEmitter {
  readonly config: Record<string, unknown>;
  readonly end: ReturnType<typeof vi.fn>;
  readonly query: ReturnType<typeof vi.fn>;
}

vi.mock("pg", () => ({
  default: {
    Client: class extends EventEmitter {
      readonly connect = connect;
      readonly end = vi.fn(() => Promise.resolve());
      readonly query = vi.fn(() => Promise.resolve());

      constructor(readonly config: Record<string, unknown>) {
        super();
        clients.push(this);
      }
    },
  },
}));

// Fake timers do not reach `node:timers/promises`: same contract over the
// global `setTimeout`, which they do.
vi.mock("node:timers/promises", () => ({
  setTimeout: (
    ms: number,
    value: unknown,
    { signal }: { signal: AbortSignal }
  ) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(value), ms);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    }),
}));

const MAX_FIRST_RECONNECT_MS = 2000;

describe("EventDeliveryListener", () => {
  const info = vi.fn();
  const warn = vi.fn();
  const wake = vi.fn();
  const stop = vi.fn<() => Promise<void>>();
  let listener: EventDeliveryListener;

  const flush = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    clients.length = 0;
    connect.mockResolvedValue(undefined);
    stop.mockResolvedValue(undefined);
    const env: Record<string, string> = {
      APP_SLUG: "acme",
      DATABASE_LISTEN_URL: "postgresql://user:pass@direct:5432/acme?schema=app",
    };
    listener = new EventDeliveryListener(
      { stop, wake } as unknown as EventDeliveryWorker,
      { get: (key: string) => env[key] } as unknown as EnvService,
      { info, warn } as unknown as pino.Logger
    );
    listener.onApplicationBootstrap();
  });

  afterEach(async () => {
    const closing = listener.onModuleDestroy();
    await vi.runAllTimersAsync();
    await closing;
    vi.useRealTimers();
  });

  it("listens on its own connection to DATABASE_LISTEN_URL and wakes the worker", async () => {
    await flush();

    expect(clients[0]?.config).toMatchObject({
      application_name: "acme-event-listener",
      connectionString: "postgresql://user:pass@direct:5432/acme",
    });
    expect(clients[0]?.query).toHaveBeenCalledWith("LISTEN outbox_new_event");
    expect(wake).toHaveBeenCalledTimes(1);

    clients[0]?.emit("notification");

    expect(wake).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toEqual({
      event: LISTENER_CONNECTED_EVENT,
    });
  });

  it("connects again after a loss and wakes the worker", async () => {
    await flush();
    const reason = new Error("terminated");

    clients[0]?.emit("error", reason);
    clients[0]?.emit("end");
    await flush();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      { err: reason, event: LISTENER_DISCONNECTED_EVENT },
      expect.any(String)
    );
    expect(clients).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(MAX_FIRST_RECONNECT_MS);

    expect(clients).toHaveLength(2);
    expect(clients[0]?.end).toHaveBeenCalled();
    expect(wake).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledTimes(2);
  });

  it("warns once per outage, however many attempts fail", async () => {
    await flush();
    connect.mockRejectedValue(new Error("refused"));

    clients[0]?.emit("end");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(clients.length).toBeGreaterThan(4);
    expect(warn).toHaveBeenCalledTimes(1);

    connect.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(info).toHaveBeenCalledTimes(2);

    clients.at(-1)?.emit("end");
    await flush();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("closes the connection only after the worker stopped, without a warning", async () => {
    await flush();
    let workerStopped: () => void = () => undefined;
    stop.mockReturnValue(
      new Promise((resolve) => {
        workerStopped = resolve;
      })
    );

    const closing = listener.onModuleDestroy();
    await flush();
    expect(clients[0]?.end).not.toHaveBeenCalled();

    workerStopped();
    await closing;
    expect(clients[0]?.end).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not hold the shutdown for a connection that never closes", async () => {
    await flush();
    clients[0]?.end.mockReturnValue(new Promise(() => undefined));

    const closed = vi.fn();
    const closing = listener.onModuleDestroy().then(closed);
    await vi.advanceTimersByTimeAsync(1000);

    expect(closed).toHaveBeenCalled();
    await closing;
  });
});
