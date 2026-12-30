import { Injectable } from "@nestjs/common";
import { UnitOfWorkNotActiveError } from "@/shared/application/unit-of-work";
import { EnvService } from "@/shared/infra/config/env.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { backoffMs } from "./backoff";
import { DeliveryLeaseLostError } from "./delivery-lease-lost.error";
import { describeDeliveryError } from "./describe-delivery-error";

/**
 * Queue over `event_deliveries` (ADR-0039, item 5). The most sensitive SQL of
 * the event pipeline: change it only with the concurrency tests of
 * `event-delivery.queue.int-spec.ts`.
 *
 * Every timestamp here is PostgreSQL's `now()`: many workers, one clock. The
 * exception is the initial `next_attempt_at`: Prisma fills `@default(now())`
 * with the clock of the writing process, so skew there delays the first claim.
 *
 * `claim`, one statement on its own transaction:
 * - `status = 'PENDING' AND next_attempt_at <= now()`: due deliveries only. A
 *   claimed one has `next_attempt_at` in the future (the lease), so it is
 *   hidden until it completes, fails or the lease expires.
 * - `consumer = ANY(...)`: only consumers this process knows; during a deploy,
 *   an old worker leaves the deliveries of a new consumer alone.
 * - `NOT EXISTS (older)`: order per `(consumer, ordering_key)`. Any older
 *   `PENDING` delivery blocks, also in backoff, leased or locked by another
 *   worker. The subquery takes no lock on purpose: a plain read still sees
 *   locked rows, while `FOR UPDATE SKIP LOCKED` there would hide them and
 *   break the order. `FAILED` does not block.
 * - `FOR UPDATE ... SKIP LOCKED LIMIT 1`: concurrent claims take different
 *   rows without waiting. If a row was claimed and committed after our
 *   snapshot, PostgreSQL re-checks the `WHERE` on its new version and drops it.
 * - `AS MATERIALIZED`: the subquery runs exactly once, so exactly one row is
 *   locked and updated.
 * - `attempts + 1`: identifies the claim. `complete` and `fail` match on it, so
 *   an owner whose lease was taken over changes nothing.
 *
 * Known limit: `seq` is assigned on INSERT, not on COMMIT. Of two concurrent
 * transactions writing the same key, the higher `seq` may commit, and be
 * claimed, first. Writers of one aggregate are serialized by its version.
 */

/** Room after the handler timeout for the `DELETE`, the commit or `fail`. */
export const LEASE_MARGIN_MS = 10_000;

export interface ClaimedDelivery {
  /** Number of this attempt (1 = the first) and token of the claim. */
  readonly attempts: number;
  readonly consumer: string;
  /** As stored in the Outbox: validate it with the contract before use. */
  readonly envelope: unknown;
  readonly eventId: string;
  /** From its own column: trusted even when the envelope is invalid. */
  readonly eventName: string;
  readonly id: string;
  readonly orderingKey: string;
}

/** What identifies one claim of one delivery. */
export type DeliveryClaim = Pick<ClaimedDelivery, "attempts" | "id">;

/** What `fail` did to the delivery. */
export type RecordedFailure =
  /** Another attempt is scheduled. */
  | { readonly nextAttemptAt: Date; readonly status: "retrying" }
  /** `FAILED`: nobody takes it again without a redrive. */
  | { readonly status: "dead" }
  /** Nothing: the delivery belongs to another claim now. */
  | { readonly status: "lease_lost" };

@Injectable()
export class EventDeliveryQueue {
  private readonly leaseMs: number;
  private readonly maxAttempts: number;

  constructor(
    private readonly prisma: PrismaService,
    env: EnvService
  ) {
    this.leaseMs = env.get("EVENT_HANDLER_TIMEOUT_MS") + LEASE_MARGIN_MS;
    this.maxAttempts = env.get("EVENT_DELIVERY_MAX_ATTEMPTS");
  }

  /**
   * Takes one due delivery of `consumers`, or `null` when there is none. Uses
   * the root client: the attempt and the lease survive the handler's rollback.
   */
  async claim(consumers: readonly string[]): Promise<ClaimedDelivery | null> {
    if (consumers.length === 0) {
      return null;
    }
    const [claimed] = await this.prisma.rootClient.$queryRaw<ClaimedDelivery[]>`
      WITH next AS MATERIALIZED (
        SELECT candidate.id
          FROM event_deliveries AS candidate
         WHERE candidate.status = 'PENDING'
           AND candidate.next_attempt_at <= now()
           AND candidate.consumer = ANY(${[...consumers]}::text[])
           AND NOT EXISTS (
                 SELECT 1
                   FROM event_deliveries AS older
                  WHERE older.status = 'PENDING'
                    AND older.consumer = candidate.consumer
                    AND older.ordering_key = candidate.ordering_key
                    AND older.seq < candidate.seq
               )
         ORDER BY candidate.next_attempt_at, candidate.seq
         LIMIT 1
           FOR UPDATE OF candidate SKIP LOCKED
      )
      UPDATE event_deliveries AS delivery
         SET attempts = delivery.attempts + 1,
             next_attempt_at = now()
               + ${this.leaseMs}::double precision * interval '1 millisecond'
        FROM next, outbox_events AS event
       WHERE delivery.id = next.id
         AND event.id = delivery.event_id
      RETURNING delivery.id,
                delivery.event_id AS "eventId",
                event.event_name AS "eventName",
                delivery.consumer,
                delivery.ordering_key AS "orderingKey",
                delivery.attempts,
                event.payload AS envelope`;
    return claimed ?? null;
  }

  /**
   * Deletes the delivery in the active `uow.execute`, so that it commits (or
   * rolls back) with the effects of the handler.
   *
   * @throws UnitOfWorkNotActiveError outside `uow.execute`.
   * @throws DeliveryLeaseLostError when another claim took the delivery over.
   */
  async complete({ attempts, id }: DeliveryClaim): Promise<void> {
    const { client, rootClient } = this.prisma;
    if (client === rootClient) {
      throw new UnitOfWorkNotActiveError("complete (EventDeliveryQueue)");
    }
    const deleted = await client.$queryRaw<{ id: string }[]>`
      DELETE FROM event_deliveries
       WHERE id = ${id}::uuid AND attempts = ${attempts}
      RETURNING id`;
    if (deleted.length === 0) {
      throw new DeliveryLeaseLostError(id, attempts);
    }
  }

  /**
   * Schedules the next attempt with backoff or, on the last attempt or a
   * non-retryable error, marks the delivery `FAILED`. No-op when the lease was
   * lost. Uses the root client; call it after the handler's rollback.
   */
  async fail(
    { attempts, id }: DeliveryClaim,
    error: unknown,
    { retryable }: { readonly retryable: boolean }
  ): Promise<RecordedFailure> {
    const lastError = describeDeliveryError(error);
    if (!retryable || attempts >= this.maxAttempts) {
      const dead = await this.prisma.rootClient.$queryRaw<{ id: string }[]>`
        UPDATE event_deliveries
           SET status = 'FAILED', failed_at = now(), last_error = ${lastError}
         WHERE id = ${id}::uuid
           AND attempts = ${attempts}
           AND status = 'PENDING'
        RETURNING id`;
      return { status: dead.length === 0 ? "lease_lost" : "dead" };
    }
    const [retry] = await this.prisma.rootClient.$queryRaw<
      { nextAttemptAt: Date }[]
    >`
      UPDATE event_deliveries
         SET last_error = ${lastError},
             next_attempt_at = now()
               + ${backoffMs(attempts)}::double precision * interval '1 millisecond'
       WHERE id = ${id}::uuid
         AND attempts = ${attempts}
         AND status = 'PENDING'
      RETURNING next_attempt_at AS "nextAttemptAt"`;
    return retry === undefined
      ? { status: "lease_lost" }
      : { nextAttemptAt: retry.nextAttemptAt, status: "retrying" };
  }
}
