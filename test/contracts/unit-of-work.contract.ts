import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type RequestContext,
  RequestContextNotActiveError,
} from "@/shared/application/context/request-context.port";
import {
  DomainEventDispatchLimitError,
  InvalidIntegrationEventError,
  InvalidOrderingKeyError,
  MAX_DISPATCH_ROUNDS,
  type UnitOfWork,
  UnitOfWorkNotActiveError,
  UnitOfWorkRollbackOnlyError,
} from "@/shared/application/unit-of-work";
import { defineIntegrationEventContract } from "@/shared/contracts/events/define-integration-event-contract";
import { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { ConcurrencyError } from "@/shared/core/errors/common-errors";
import { BaseDomainEvent } from "@/shared/core/events/domain-event";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";
import { left, right } from "@/shared/core/logic/either";
import { OptimisticLockException } from "@/shared/infra/database/optimistic-lock.exception";
import type { EventDeliveryDraft } from "@/shared/infra/messaging/build-event-deliveries";
import { fakeSubscriptions } from "@/test/fakes/fake-subscriptions";

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** Integration Event of the contract suite. */
export const probeCreated = defineIntegrationEventContract({
  eventName: "testing.probe.created.v1",
  payloadSchema: z.object({ label: z.string().min(1) }),
  schemaVersion: 2,
});

/** Integration Event that nobody consumes. */
export const probeIgnored = defineIntegrationEventContract({
  eventName: "testing.probe.ignored.v1",
  payloadSchema: z.object({ label: z.string().min(1) }),
  schemaVersion: 1,
});

/** Integration Event whose consumer has an `orderingKey` that throws. */
export const probeUnkeyed = defineIntegrationEventContract({
  eventName: "testing.probe.unkeyed.v1",
  payloadSchema: z.object({ label: z.string().min(1) }),
  schemaVersion: 1,
});

const CONSUMER_BY_AGGREGATE = "testing.by-aggregate";
const CONSUMER_BY_LABEL = "testing.by-label";

/** Registry that the `uow` of every fixture must use. */
export const unitOfWorkContractSubscriptions = fakeSubscriptions({
  [probeCreated.eventName]: [
    CONSUMER_BY_AGGREGATE,
    {
      consumer: CONSUMER_BY_LABEL,
      orderingKey: ({ payload }) => (payload as { label: string }).label,
    },
  ],
  [probeUnkeyed.eventName]: [
    CONSUMER_BY_AGGREGATE,
    {
      consumer: CONSUMER_BY_LABEL,
      orderingKey: () => {
        throw new Error("no key");
      },
    },
  ],
});

export const PROBE_CHANGED = "probe.changed";

export class ProbeChanged extends BaseDomainEvent<typeof PROBE_CHANGED> {
  readonly eventName = PROBE_CHANGED;

  constructor(aggregateId: UniqueEntityID) {
    super(aggregateId);
  }
}

/** Aggregate of the contract suite: `change()` raises `ProbeChanged`. */
export class Probe extends AggregateRoot<Record<string, never>> {
  static create(): Probe {
    return new Probe({});
  }

  change(): void {
    this.addDomainEvent(new ProbeChanged(this.id));
  }
}

/**
 * What an implementation gives the suite. `insertProbe` / `countProbes` write
 * and read a labelled row through the same transaction mechanism a real
 * repository uses (a table for Prisma, an enlisted in-memory repository for
 * the fake).
 */
export interface UnitOfWorkContractFixture {
  /** Deliveries committed for the events of `aggregateId`, in any order. */
  committedDeliveries: (aggregateId: string) => Promise<EventDeliveryDraft[]>;
  /** Integration Events committed for `aggregateId`. */
  committedEvents: (
    aggregateId: string
  ) => Promise<IntegrationEventEnvelope<unknown>[]>;
  countProbes: (label: string) => Promise<number>;
  inContext: <T>(
    fn: () => Promise<T>,
    overrides?: Partial<RequestContext>
  ) => Promise<T>;
  insertProbe: (label: string) => Promise<void>;
  /** Replaces the handler of `ProbeChanged` for the current test. */
  onProbeChanged: (handler: (event: ProbeChanged) => Promise<void>) => void;
  readonly uow: UnitOfWork;
  /** Same `UnitOfWork`, called with no active `RequestContext`. */
  readonly withoutContext: UnitOfWork;
}

/** Labels are unique per call: a real database keeps rows between tests. */
const uniqueLabel = (name: string) =>
  `${name}-${UniqueEntityID.create().toString()}`;

const eventFor = (aggregateId: string, label = "probe") => ({
  aggregateId,
  aggregateVersion: 1,
  payload: { label },
});

/**
 * Shared behaviour of every `UnitOfWork` (ADR-0009, ADR-0025, ADR-0030):
 * runs against the `PrismaUnitOfWork` (int) and the `FakeUnitOfWork` (unit),
 * so the fake cannot drift from the real one (T3.11).
 *
 * `setup` runs before each test and must give a fixture whose
 * `ProbeChanged` handler does nothing.
 */
export const describeUnitOfWorkContract = (
  name: string,
  setup: () => UnitOfWorkContractFixture
): void => {
  describe(`${name} — UnitOfWork contract`, () => {
    let f: UnitOfWorkContractFixture;

    beforeEach(() => {
      f = setup();
    });

    describe("atomicity", () => {
      it("commits on Right and returns its value", async () => {
        const label = uniqueLabel("right");

        const result = await f.inContext(() =>
          f.uow.execute(async () => {
            await f.insertProbe(label);
            return right(label);
          })
        );

        expect(result.isRight() && result.value).toBe(label);
        await expect(f.countProbes(label)).resolves.toBe(1);
      });

      it("rolls back on Left and returns the same Left", async () => {
        const label = uniqueLabel("left");
        const aggregateId = UniqueEntityID.create().toString();
        const failure = { code: "TEST.REJECTED" };

        const result = await f.inContext(() =>
          f.uow.execute(async () => {
            await f.insertProbe(label);
            f.uow.addIntegrationEvent(probeCreated, eventFor(aggregateId));
            return left(failure);
          })
        );

        expect(result.isLeft() && result.value).toBe(failure);
        await expect(f.countProbes(label)).resolves.toBe(0);
        await expect(f.committedEvents(aggregateId)).resolves.toEqual([]);
      });

      it("rolls back the writes and the events and rethrows when the work throws", async () => {
        const label = uniqueLabel("throws");
        const aggregateId = UniqueEntityID.create().toString();

        await expect(
          f.inContext(() =>
            f.uow.execute(async () => {
              await f.insertProbe(label);
              f.uow.addIntegrationEvent(probeCreated, eventFor(aggregateId));
              throw new Error("boom");
            })
          )
        ).rejects.toThrow("boom");

        await expect(f.countProbes(label)).resolves.toBe(0);
        await expect(f.committedEvents(aggregateId)).resolves.toEqual([]);
      });

      it("turns an OptimisticLockException into left(ConcurrencyError) and rolls back", async () => {
        const label = uniqueLabel("conflict");
        const id = UniqueEntityID.create().toString();

        const result = await f.inContext(() =>
          f.uow.execute(async () => {
            await f.insertProbe(label);
            throw new OptimisticLockException("Probe", id, 3);
          })
        );

        expect(result.isLeft() && result.value).toBeInstanceOf(
          ConcurrencyError
        );
        expect(result.value).toMatchObject({
          args: { id, resource: "Probe" },
          code: "COMMON.CONCURRENCY_CONFLICT",
        });
        await expect(f.countProbes(label)).resolves.toBe(0);
      });
    });

    describe("Domain Events", () => {
      it("runs the handlers before the commit, in the same unit of work", async () => {
        const label = uniqueLabel("from-handler");
        f.onProbeChanged(() => f.insertProbe(label));

        await f.inContext(() =>
          f.uow.execute(() => {
            const probe = Probe.create();
            probe.change();
            f.uow.track(probe);
            return Promise.resolve(right(undefined));
          })
        );

        await expect(f.countProbes(label)).resolves.toBe(1);
      });

      it("does not dispatch when the work returns Left", async () => {
        let handled = 0;
        f.onProbeChanged(() => {
          handled += 1;
          return Promise.resolve();
        });

        await f.inContext(() =>
          f.uow.execute(() => {
            const probe = Probe.create();
            probe.change();
            f.uow.track(probe);
            return Promise.resolve(left("rejected"));
          })
        );

        expect(handled).toBe(0);
      });

      it("undoes the work and the handler writes when a handler fails", async () => {
        const workLabel = uniqueLabel("work");
        const handlerLabel = uniqueLabel("handler");
        f.onProbeChanged(async () => {
          await f.insertProbe(handlerLabel);
          throw new Error("handler failed");
        });

        await expect(
          f.inContext(() =>
            f.uow.execute(async () => {
              await f.insertProbe(workLabel);
              const probe = Probe.create();
              probe.change();
              f.uow.track(probe);
              return right(undefined);
            })
          )
        ).rejects.toThrow("handler failed");

        await expect(f.countProbes(workLabel)).resolves.toBe(0);
        await expect(f.countProbes(handlerLabel)).resolves.toBe(0);
      });

      it("re-dispatches events raised by handlers on other tracked aggregates", async () => {
        const first = Probe.create();
        const second = Probe.create();
        const handled: string[] = [];
        f.onProbeChanged((event) => {
          handled.push(event.aggregateId.toString());
          if (event.aggregateId.equals(first.id)) {
            second.change();
          }
          return Promise.resolve();
        });

        await f.inContext(() =>
          f.uow.execute(() => {
            f.uow.track(first);
            f.uow.track(second);
            first.change();
            return Promise.resolve(right(undefined));
          })
        );

        expect(handled).toEqual([first.id.toString(), second.id.toString()]);
      });

      it("stops a handler cycle at the dispatch limit and rolls back", async () => {
        const label = uniqueLabel("cycle");
        const probe = Probe.create();
        let rounds = 0;
        f.onProbeChanged(() => {
          rounds += 1;
          probe.change();
          return Promise.resolve();
        });

        await expect(
          f.inContext(() =>
            f.uow.execute(async () => {
              await f.insertProbe(label);
              f.uow.track(probe);
              probe.change();
              return right(undefined);
            })
          )
        ).rejects.toBeInstanceOf(DomainEventDispatchLimitError);

        expect(rounds).toBe(MAX_DISPATCH_ROUNDS);
        await expect(f.countProbes(label)).resolves.toBe(0);
      });
    });

    describe("Integration Events", () => {
      it("commits the envelope filled from the request context", async () => {
        const aggregateId = UniqueEntityID.create().toString();
        const tenantId = UniqueEntityID.create().toString();
        const correlationId = `corr-${UniqueEntityID.create().toString()}`;

        await f.inContext(
          () =>
            f.uow.execute(() => {
              f.uow.addIntegrationEvent(
                probeCreated,
                eventFor(aggregateId, "created")
              );
              return Promise.resolve(right(undefined));
            }),
          { correlationId, tenantId }
        );

        const [envelope, ...rest] = await f.committedEvents(aggregateId);
        expect(rest).toEqual([]);
        expect(envelope?.eventId).toMatch(UUID_V7);
        expect(envelope).toMatchObject({
          aggregateId,
          aggregateVersion: 1,
          correlationId,
          eventName: "testing.probe.created.v1",
          payload: { label: "created" },
          schemaVersion: 2,
          tenantId,
        });
      });

      it("throws InvalidIntegrationEventError (never a Left) on an invalid payload and rolls back", async () => {
        const label = uniqueLabel("invalid-payload");

        await expect(
          f.inContext(() =>
            f.uow.execute(async () => {
              await f.insertProbe(label);
              f.uow.addIntegrationEvent(
                probeCreated,
                eventFor(UniqueEntityID.create().toString(), "")
              );
              return right(undefined);
            })
          )
        ).rejects.toBeInstanceOf(InvalidIntegrationEventError);

        await expect(f.countProbes(label)).resolves.toBe(0);
      });
    });

    describe("deliveries (ADR-0039, item 3)", () => {
      const byConsumer = (a: EventDeliveryDraft, b: EventDeliveryDraft) =>
        a.consumer.localeCompare(b.consumer);

      it("commits one delivery per consumer, each with its own orderingKey", async () => {
        const aggregateId = UniqueEntityID.create().toString();

        await f.inContext(() =>
          f.uow.execute(() => {
            f.uow.addIntegrationEvent(
              probeCreated,
              eventFor(aggregateId, "by-label-key")
            );
            return Promise.resolve(right(undefined));
          })
        );

        const [envelope] = await f.committedEvents(aggregateId);
        const deliveries = await f.committedDeliveries(aggregateId);
        expect(deliveries.sort(byConsumer)).toEqual([
          {
            consumer: CONSUMER_BY_AGGREGATE,
            eventId: envelope?.eventId,
            eventName: probeCreated.eventName,
            orderingKey: aggregateId,
          },
          {
            consumer: CONSUMER_BY_LABEL,
            eventId: envelope?.eventId,
            eventName: probeCreated.eventName,
            orderingKey: "by-label-key",
          },
        ]);
      });

      it("commits the event without deliveries when nobody consumes it", async () => {
        const aggregateId = UniqueEntityID.create().toString();

        await f.inContext(() =>
          f.uow.execute(() => {
            f.uow.addIntegrationEvent(probeIgnored, eventFor(aggregateId));
            return Promise.resolve(right(undefined));
          })
        );

        await expect(f.committedEvents(aggregateId)).resolves.toHaveLength(1);
        await expect(f.committedDeliveries(aggregateId)).resolves.toEqual([]);
      });

      it("commits no delivery on Left", async () => {
        const aggregateId = UniqueEntityID.create().toString();

        await f.inContext(() =>
          f.uow.execute(() => {
            f.uow.addIntegrationEvent(probeCreated, eventFor(aggregateId));
            return Promise.resolve(left("rejected"));
          })
        );

        await expect(f.committedDeliveries(aggregateId)).resolves.toEqual([]);
      });

      it("commits no delivery when the work throws", async () => {
        const aggregateId = UniqueEntityID.create().toString();

        await expect(
          f.inContext(() =>
            f.uow.execute(() => {
              f.uow.addIntegrationEvent(probeCreated, eventFor(aggregateId));
              return Promise.reject(new Error("boom"));
            })
          )
        ).rejects.toThrow("boom");

        await expect(f.committedDeliveries(aggregateId)).resolves.toEqual([]);
      });

      it("commits neither event nor delivery when a nested Left makes it rollback-only", async () => {
        const aggregateId = UniqueEntityID.create().toString();

        await expect(
          f.inContext(() =>
            f.uow.execute(async () => {
              f.uow.addIntegrationEvent(probeCreated, eventFor(aggregateId));
              await f.uow.execute(async () => left("inner failure"));
              return right(undefined);
            })
          )
        ).rejects.toBeInstanceOf(UnitOfWorkRollbackOnlyError);

        await expect(f.committedEvents(aggregateId)).resolves.toEqual([]);
        await expect(f.committedDeliveries(aggregateId)).resolves.toEqual([]);
      });

      it("throws InvalidOrderingKeyError (never a Left) and rolls everything back when an orderingKey throws", async () => {
        const label = uniqueLabel("unkeyed");
        const aggregateId = UniqueEntityID.create().toString();

        await expect(
          f.inContext(() =>
            f.uow.execute(async () => {
              await f.insertProbe(label);
              f.uow.addIntegrationEvent(probeCreated, eventFor(aggregateId));
              f.uow.addIntegrationEvent(probeUnkeyed, eventFor(aggregateId));
              return right(undefined);
            })
          )
        ).rejects.toBeInstanceOf(InvalidOrderingKeyError);

        await expect(f.countProbes(label)).resolves.toBe(0);
        await expect(f.committedEvents(aggregateId)).resolves.toEqual([]);
        await expect(f.committedDeliveries(aggregateId)).resolves.toEqual([]);
      });
    });

    describe("nested execute (ADR-0030, 5A)", () => {
      it("joins the outer unit of work and commits once", async () => {
        const label = uniqueLabel("nested");
        const aggregateId = UniqueEntityID.create().toString();

        const result = await f.inContext(() =>
          f.uow.execute(async () => {
            await f.insertProbe(label);
            f.uow.addIntegrationEvent(probeCreated, eventFor(aggregateId));
            const inner = await f.uow.execute(async () => {
              await f.insertProbe(label);
              f.uow.addIntegrationEvent(probeCreated, eventFor(aggregateId));
              return right("inner");
            });
            return right(inner.value);
          })
        );

        expect(result.value).toBe("inner");
        await expect(f.countProbes(label)).resolves.toBe(2);
        await expect(f.committedEvents(aggregateId)).resolves.toHaveLength(2);
      });

      it("rolls everything back when the outer level returns Right after an inner Left", async () => {
        const label = uniqueLabel("nested-left");

        await expect(
          f.inContext(() =>
            f.uow.execute(async () => {
              await f.insertProbe(label);
              const inner = await f.uow.execute(async () => {
                await f.insertProbe(label);
                return left("inner failure");
              });
              expect(inner.value).toBe("inner failure");
              return right(undefined);
            })
          )
        ).rejects.toBeInstanceOf(UnitOfWorkRollbackOnlyError);

        await expect(f.countProbes(label)).resolves.toBe(0);
      });

      it("is rollback-only when the outer level swallows an inner exception", async () => {
        const label = uniqueLabel("nested-throw");

        await expect(
          f.inContext(() =>
            f.uow.execute(async () => {
              await f.insertProbe(label);
              await f.uow
                .execute(() => Promise.reject(new Error("inner")))
                .catch(() => undefined);
              return right(undefined);
            })
          )
        ).rejects.toBeInstanceOf(UnitOfWorkRollbackOnlyError);

        await expect(f.countProbes(label)).resolves.toBe(0);
      });

      it("returns the inner Left without UnitOfWorkRollbackOnlyError when the outer level propagates it", async () => {
        const label = uniqueLabel("nested-propagated");

        const result = await f.inContext(() =>
          f.uow.execute(async () => {
            await f.insertProbe(label);
            return f.uow.execute(async () => left("inner failure"));
          })
        );

        expect(result.value).toBe("inner failure");
        await expect(f.countProbes(label)).resolves.toBe(0);
      });
    });

    describe("misuse (programming errors)", () => {
      it("requires a RequestContext", async () => {
        await expect(
          f.withoutContext.execute(async () => right(undefined))
        ).rejects.toBeInstanceOf(RequestContextNotActiveError);
      });

      it("rejects track and addIntegrationEvent outside execute", () => {
        expect(() => f.uow.track(Probe.create())).toThrow(
          UnitOfWorkNotActiveError
        );
        expect(() =>
          f.uow.addIntegrationEvent(
            probeCreated,
            eventFor(UniqueEntityID.create().toString())
          )
        ).toThrow(UnitOfWorkNotActiveError);
      });
    });
  });
};
