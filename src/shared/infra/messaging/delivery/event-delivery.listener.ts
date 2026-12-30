import { setTimeout as sleep } from "node:timers/promises";
import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import pg from "pg";
import type pino from "pino";
import { EnvService } from "@/shared/infra/config/env.service";
import { parsePgConnectionSettings } from "@/shared/infra/database/prisma/create-prisma-pg-adapter";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { OUTBOX_CHANNEL } from "../outbox-channel";
import { reconnectMs } from "./backoff";
import { EventDeliveryWorker } from "./event-delivery.worker";

/** Transitions of the `LISTEN` connection (ADR-0013); never one per `NOTIFY`. */
export const LISTENER_CONNECTED_EVENT = "event.listener.connected";
export const LISTENER_DISCONNECTED_EVENT = "event.listener.disconnected";

const CONNECT_TIMEOUT_MS = 10_000;
/** Finds a peer that vanished without closing the connection. */
const KEEP_ALIVE_DELAY_MS = 10_000;
/** Longest wait for the connection to close: a dead one must not hold the shutdown. */
const CLOSE_TIMEOUT_MS = 1000;

/**
 * Wakes the delivery worker when a commit writes deliveries (ADR-0039, item 5).
 * The only `LISTEN` of the app, on a `pg` connection of its own
 * (`DATABASE_LISTEN_URL`): Prisma and PgBouncer in transaction mode do not
 * support it. While the connection is down, the poll of the worker still
 * delivers, so a failure here never stops the process nor its readiness.
 */
@Injectable()
export class EventDeliveryListener
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly config: pg.ClientConfig;
  /** Connection failures in a row; also "already warned about this outage". */
  private failures = 0;
  private running: Promise<void> = Promise.resolve();
  private readonly stopping = new AbortController();

  constructor(
    private readonly worker: EventDeliveryWorker,
    env: EnvService,
    @Inject(ROOT_LOGGER) private readonly logger: pino.Logger
  ) {
    const { connectionString } = parsePgConnectionSettings(
      env.get("DATABASE_LISTEN_URL")
    );
    this.config = {
      application_name: `${env.get("APP_SLUG")}-event-listener`,
      connectionString,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      keepAlive: true,
      keepAliveInitialDelayMillis: KEEP_ALIVE_DELAY_MS,
    };
  }

  /** Does not wait for the connection: the worker delivers without it. */
  onApplicationBootstrap(): void {
    this.running = this.run();
  }

  /** The worker stops first; the stores close after this (`WorkersModule`). */
  async onModuleDestroy(): Promise<void> {
    await this.worker.stop();
    this.stopping.abort();
    const deadline = new AbortController();
    await Promise.race([
      this.running,
      sleep(CLOSE_TIMEOUT_MS, undefined, { signal: deadline.signal }).catch(
        () => undefined
      ),
    ]);
    deadline.abort();
  }

  /** Never rejects: connects again until `onModuleDestroy`. */
  private async run(): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      // biome-ignore lint/performance/noAwaitInLoops: one connection at a time.
      const reason = await this.listen(signal);
      if (signal.aborted) {
        return;
      }
      if (this.failures === 0) {
        this.logger.warn(
          { err: reason, event: LISTENER_DISCONNECTED_EVENT },
          "Event listener disconnected"
        );
      }
      this.failures += 1;
      // Rejects only when `onModuleDestroy` ends the wait.
      await sleep(reconnectMs(this.failures), undefined, { signal }).catch(
        () => undefined
      );
    }
  }

  /** One connection, from `connect` to its loss. Resolves with the reason. */
  private async listen(signal: AbortSignal): Promise<unknown> {
    const client = new pg.Client(this.config);
    // Before `connect`: an `error` event without a listener ends the process.
    let release: (reason: unknown) => void = () => undefined;
    const over = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    client.on("error", release);
    client.once("end", () => release(new Error("Connection ended")));
    signal.addEventListener("abort", release);
    client.on("notification", () => this.worker.wake());
    try {
      await client.connect();
      await client.query(`LISTEN ${OUTBOX_CHANNEL}`);
      if (!signal.aborted) {
        this.failures = 0;
        this.logger.info(
          { event: LISTENER_CONNECTED_EVENT },
          "Event listener connected"
        );
        // Whatever was committed before this `LISTEN` sent no notification here.
        this.worker.wake();
      }
      return await over;
    } catch (error) {
      return error;
    } finally {
      signal.removeEventListener("abort", release);
      await client.end().catch(() => undefined);
    }
  }
}
