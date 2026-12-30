import { Global, Module } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import {
  UnitOfWork,
  UnitOfWorkNotActiveError,
} from "@/shared/application/unit-of-work";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { right } from "@/shared/core/logic/either";
import { EnvModule } from "@/shared/infra/config/env.module";
import { EnvService } from "@/shared/infra/config/env.service";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { UnitOfWorkModule } from "@/shared/infra/database/unit-of-work.module";
import { unitOfWorkContractSubscriptions } from "@/test/contracts/unit-of-work.contract";
import { getTestSchema, withOwnerClient } from "@/test/support/postgres";
import { MAX_BACKOFF_MS, MIN_BACKOFF_MS } from "./backoff";
import { DeliveryLeaseLostError } from "./delivery-lease-lost.error";
import {
  type ClaimedDelivery,
  type DeliveryClaim,
  EventDeliveryQueue,
  LEASE_MARGIN_MS,
} from "./event-delivery.queue";

const A = "testing.a";
const B = "testing.b";
const RETRYABLE = { retryable: true } as const;
const BOOM = new Error("boom");

/** The `UnitOfWorkModule` needs the registry; no event is written through it. */
@Global()
@Module({
  exports: [IntegrationEventSubscriptions],
  providers: [
    {
      provide: IntegrationEventSubscriptions,
      useValue: unitOfWorkContractSubscriptions,
    },
  ],
})
class SubscriptionsModule {}

interface DeliveryRow {
  readonly attempts: number;
  readonly failedAt: Date | null;
  readonly lastError: string | null;
  readonly status: string;
  /** `next_attempt_at - now()`, both read by PostgreSQL. */
  readonly waitMs: number;
}

const asOwner = <T>(fn: (owner: pg.Client) => Promise<T>): Promise<T> =>
  withOwnerClient(getTestSchema().migrationUrl, fn);

const rowOf = (id: string): Promise<DeliveryRow | undefined> =>
  asOwner(async (owner) => {
    const { rows } = await owner.query<DeliveryRow>(
      `SELECT attempts, status::text AS status, last_error AS "lastError",
              failed_at AS "failedAt",
              (extract(epoch FROM next_attempt_at - now()) * 1000)::float8
                AS "waitMs"
         FROM event_deliveries WHERE id = $1`,
      [id]
    );
    return rows[0];
  });

/** Stands for the time passing: ends the backoff or the lease. */
const makeDue = (id: string): Promise<unknown> =>
  asOwner((owner) =>
    owner.query(
      "UPDATE event_deliveries SET next_attempt_at = now() - interval '1 second' WHERE id = $1",
      [id]
    )
  );

const setAttempts = (id: string, attempts: number): Promise<unknown> =>
  asOwner((owner) =>
    owner.query("UPDATE event_deliveries SET attempts = $2 WHERE id = $1", [
      id,
      attempts,
    ])
  );

/** One event with one due delivery; calls in sequence get increasing `seq`. */
const enqueue = (consumer: string, orderingKey: string): Promise<string> =>
  asOwner(async (owner) => {
    const id = UniqueEntityID.create().toString();
    const eventId = UniqueEntityID.create().toString();
    await owner.query(
      `INSERT INTO outbox_events
         (id, aggregate_id, event_name, event_version, payload, occurred_at)
       VALUES ($1, $1, 'testing.probe.created.v1', 1, $2, now())`,
      [eventId, { eventId }]
    );
    await owner.query(
      `INSERT INTO event_deliveries
         (id, event_id, consumer, ordering_key, next_attempt_at)
       VALUES ($1, $2, $3, $4, now() - interval '1 second')`,
      [id, eventId, consumer, orderingKey]
    );
    return id;
  });

describe("EventDeliveryQueue (int)", () => {
  // Two processes: each module has its own Prisma client and pool.
  let workers: TestingModule[];
  let queue: EventDeliveryQueue;
  let otherQueue: EventDeliveryQueue;

  /** Runs `complete` as the executor will: in the handler's transaction. */
  const completeInUow = (delivery: DeliveryClaim, afterwards?: () => never) => {
    const [worker] = workers as [TestingModule];
    return worker.get(AlsRequestContext).run(
      {
        actor: {
          actorId: null,
          actorType: "SYSTEM",
          ipAddress: null,
          userAgent: null,
        },
        correlationId: "corr-delivery-queue",
        tenantId: null,
      },
      () =>
        worker.get(UnitOfWork).execute(async () => {
          await queue.complete(delivery);
          afterwards?.();
          return right(undefined);
        })
    );
  };

  const claimOrThrow = async (
    from: EventDeliveryQueue = queue
  ): Promise<ClaimedDelivery> => {
    const claimed = await from.claim([A, B]);
    if (claimed === null) {
      throw new Error("Expected a due delivery.");
    }
    return claimed;
  };

  beforeAll(async () => {
    const boot = async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          EnvModule,
          PrismaModule,
          RequestContextModule,
          SubscriptionsModule,
          UnitOfWorkModule,
        ],
        providers: [EventDeliveryQueue],
      }).compile();
      return moduleRef.init();
    };
    workers = (await Promise.all([boot(), boot()])) as TestingModule[];
    const [first, second] = workers as [TestingModule, TestingModule];
    queue = first.get(EventDeliveryQueue);
    otherQueue = second.get(EventDeliveryQueue);
  });

  afterAll(async () => {
    await Promise.all((workers ?? []).map((worker) => worker.close()));
  });

  beforeEach(async () => {
    await asOwner(async (owner) => {
      await owner.query("DELETE FROM event_deliveries");
      await owner.query("DELETE FROM outbox_events");
    });
  });

  describe("claim", () => {
    it("returns the delivery with its envelope, counts the attempt and leases it", async () => {
      const id = await enqueue(A, "key");

      const claimed = await claimOrThrow();

      expect(claimed).toEqual({
        attempts: 1,
        consumer: A,
        envelope: { eventId: claimed.eventId },
        eventId: expect.any(String),
        eventName: "testing.probe.created.v1",
        id,
        orderingKey: "key",
      });
      const [worker] = workers as [TestingModule];
      const leaseMs =
        worker.get(EnvService).get("EVENT_HANDLER_TIMEOUT_MS") +
        LEASE_MARGIN_MS;
      const row = await rowOf(id);
      expect(row).toMatchObject({ attempts: 1, status: "PENDING" });
      expect(row?.waitMs).toBeLessThanOrEqual(leaseMs);
      expect(row?.waitMs).toBeGreaterThan(leaseMs - LEASE_MARGIN_MS);
      expect(await queue.claim([A])).toBeNull();
    });

    it("never hands the same delivery to two concurrent claims", async () => {
      const ids: string[] = [];
      for (let index = 0; index < 30; index += 1) {
        // biome-ignore lint/performance/noAwaitInLoops: sequential inserts give a deterministic seq.
        ids.push(await enqueue(A, `key-${index}`));
      }

      // Each loop claims until the queue is empty; 8 loops per process.
      const drain = async (from: EventDeliveryQueue): Promise<string[]> => {
        const taken: string[] = [];
        let claimed = await from.claim([A]);
        while (claimed !== null) {
          taken.push(claimed.id);
          // biome-ignore lint/performance/noAwaitInLoops: each loop is one worker, one claim at a time.
          claimed = await from.claim([A]);
        }
        return taken;
      };
      const taken = await Promise.all(
        Array.from({ length: 16 }, (_, index) =>
          drain(index % 2 === 0 ? queue : otherQueue)
        )
      );

      // A loop may stop early while others hold locks: nothing is lost.
      const rest = await drain(queue);
      const all = [...taken.flat(), ...rest];
      expect(all).toHaveLength(ids.length);
      expect(new Set(all)).toEqual(new Set(ids));
    });

    it("lets a single concurrent claim take the head of a key", async () => {
      const first = await enqueue(A, "key");
      await enqueue(A, "key");

      const claims = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          (index % 2 === 0 ? queue : otherQueue).claim([A])
        )
      );

      expect(
        claims.filter((claimed) => claimed !== null).map(({ id }) => id)
      ).toEqual([first]);
    });

    it("holds the next delivery of a key until the older one completes", async () => {
      const first = await enqueue(A, "key");
      const second = await enqueue(A, "key");

      const claimed = await claimOrThrow();
      expect(claimed.id).toBe(first);
      expect(await otherQueue.claim([A])).toBeNull();

      await queue.fail(claimed, BOOM, RETRYABLE);
      expect(await otherQueue.claim([A])).toBeNull(); // In backoff.

      await makeDue(first);
      const retried = await claimOrThrow();
      expect(retried.id).toBe(first);
      await completeInUow(retried);
      expect((await claimOrThrow(otherQueue)).id).toBe(second);
    });

    it("releases the next delivery of a key once the older one is FAILED", async () => {
      await enqueue(A, "key");
      const second = await enqueue(A, "key");

      await queue.fail(await claimOrThrow(), BOOM, { retryable: false });

      expect((await claimOrThrow()).id).toBe(second);
    });

    it("keeps the order while the older delivery is locked by another worker", async () => {
      const first = await enqueue(A, "key");
      await enqueue(A, "key");

      await asOwner(async (owner) => {
        await owner.query("BEGIN");
        await owner.query(
          "SELECT 1 FROM event_deliveries WHERE id = $1 FOR UPDATE",
          [first]
        );
        // The first is skipped (locked) and still blocks the second.
        expect(await queue.claim([A])).toBeNull();
        await owner.query("ROLLBACK");
      });

      expect((await claimOrThrow()).id).toBe(first);
    });

    it("runs different keys and different consumers in parallel", async () => {
      const ids = [
        await enqueue(A, "key-1"),
        await enqueue(A, "key-2"),
        await enqueue(B, "key-1"),
      ];

      const claimed = [
        await claimOrThrow(),
        await claimOrThrow(otherQueue),
        await claimOrThrow(),
      ];

      expect(new Set(claimed.map(({ id }) => id))).toEqual(new Set(ids));
    });

    it("ignores consumers outside the list", async () => {
      await enqueue(B, "key");

      expect(await queue.claim([A])).toBeNull();
      expect(await queue.claim([])).toBeNull();
      expect(await queue.claim([A, B])).toMatchObject({ consumer: B });
    });
  });

  describe("complete", () => {
    it("deletes the delivery in the transaction of the unit of work", async () => {
      const id = await enqueue(A, "key");

      await completeInUow(await claimOrThrow());

      expect(await rowOf(id)).toBeUndefined();
    });

    it("keeps the delivery, attempt and lease when the transaction rolls back", async () => {
      const id = await enqueue(A, "key");
      const claimed = await claimOrThrow();

      await expect(
        completeInUow(claimed, () => {
          throw BOOM;
        })
      ).rejects.toBe(BOOM);

      const row = await rowOf(id);
      expect(row).toMatchObject({ attempts: 1, status: "PENDING" });
      expect(row?.waitMs).toBeGreaterThan(0);
    });

    it("is a programming error outside a unit of work", async () => {
      const id = await enqueue(A, "key");
      const claimed = await claimOrThrow();

      await expect(queue.complete(claimed)).rejects.toThrow(
        UnitOfWorkNotActiveError
      );
      expect(await rowOf(id)).toBeDefined();
    });

    it("reports the lease lost to the old owner once it expired and was retaken", async () => {
      const id = await enqueue(A, "key");
      const old = await claimOrThrow();
      await makeDue(id);

      const current = await claimOrThrow(otherQueue);
      expect(current).toMatchObject({ attempts: 2, id });

      await expect(completeInUow(old)).rejects.toThrow(DeliveryLeaseLostError);
      expect(await rowOf(id)).toMatchObject({ attempts: 2 });
      await completeInUow(current);
      expect(await rowOf(id)).toBeUndefined();
    });
  });

  describe("fail", () => {
    it("schedules the next attempt with backoff", async () => {
      const id = await enqueue(A, "key");

      const recorded = await queue.fail(await claimOrThrow(), BOOM, RETRYABLE);

      const row = await rowOf(id);
      expect(recorded).toEqual({
        nextAttemptAt: expect.any(Date),
        status: "retrying",
      });
      expect(row).toMatchObject({
        attempts: 1,
        failedAt: null,
        lastError: "Error",
        status: "PENDING",
      });
      // First failure: 2–4 s, far below the lease it replaces.
      expect(row?.waitMs).toBeGreaterThan(0);
      expect(row?.waitMs).toBeLessThanOrEqual(MIN_BACKOFF_MS * 2);
      expect(row?.waitMs).toBeLessThan(MAX_BACKOFF_MS);
    });

    it("marks FAILED only on the last attempt", async () => {
      const id = await enqueue(A, "key");
      const [worker] = workers as [TestingModule];
      const max = worker.get(EnvService).get("EVENT_DELIVERY_MAX_ATTEMPTS");
      await setAttempts(id, max - 2);

      await queue.fail(await claimOrThrow(), BOOM, RETRYABLE);
      expect(await rowOf(id)).toMatchObject({
        attempts: max - 1,
        status: "PENDING",
      });

      await makeDue(id);
      await expect(
        queue.fail(await claimOrThrow(), BOOM, RETRYABLE)
      ).resolves.toEqual({ status: "dead" });
      expect(await rowOf(id)).toMatchObject({
        attempts: max,
        failedAt: expect.any(Date),
        lastError: "Error",
        status: "FAILED",
      });
      expect(await queue.claim([A])).toBeNull();
    });

    it("marks FAILED on the first attempt when not retryable", async () => {
      const id = await enqueue(A, "key");

      await expect(
        queue.fail(await claimOrThrow(), BOOM, { retryable: false })
      ).resolves.toEqual({ status: "dead" });

      expect(await rowOf(id)).toMatchObject({ attempts: 1, status: "FAILED" });
    });

    it.each([true, false])(
      "does nothing after losing the lease (retryable: %s)",
      async (retryable) => {
        const id = await enqueue(A, "key");
        const old = await claimOrThrow();
        await makeDue(id);
        await claimOrThrow(otherQueue);

        await expect(queue.fail(old, BOOM, { retryable })).resolves.toEqual({
          status: "lease_lost",
        });

        const row = await rowOf(id);
        expect(row).toMatchObject({
          attempts: 2,
          lastError: null,
          status: "PENDING",
        });
        expect(row?.waitMs).toBeGreaterThan(MIN_BACKOFF_MS * 2);
      }
    );
  });
});
