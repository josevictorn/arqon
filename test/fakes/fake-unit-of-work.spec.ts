import { describe, expect, it } from "vitest";
import { Entity } from "@/shared/core/domain/entity";
import { DomainEventDispatcher } from "@/shared/core/events/domain-event-dispatcher";
import { right } from "@/shared/core/logic/either";
import {
  describeUnitOfWorkContract,
  PROBE_CHANGED,
  ProbeChanged,
  probeCreated,
} from "@/test/contracts/unit-of-work.contract";
import { InMemoryRepository } from "@/test/support/in-memory-repository";
import { FakeRequestContext } from "./fake-request-context";
import { FakeUnitOfWork } from "./fake-unit-of-work";

class ProbeRow extends Entity<{ label: string }> {
  static create(label: string): ProbeRow {
    return new ProbeRow({ label });
  }

  get label(): string {
    return this.props.label;
  }
}

describeUnitOfWorkContract("FakeUnitOfWork", () => {
  const rows = new InMemoryRepository<ProbeRow>();
  const requestContext = new FakeRequestContext();
  // ADR-0025, rule 5: every test owns its dispatcher.
  const dispatcher = new DomainEventDispatcher();
  const uow = new FakeUnitOfWork({
    dispatcher,
    repositories: [rows],
    requestContext,
  });
  let handler = async (_event: ProbeChanged) => undefined;
  dispatcher.register(PROBE_CHANGED, (event) =>
    event instanceof ProbeChanged ? handler(event) : Promise.resolve()
  );

  return {
    committedEvents: async (aggregateId) =>
      uow.publishedEvents
        .map(({ envelope }) => envelope)
        .filter((envelope) => envelope.aggregateId === aggregateId),
    countProbes: async (label) =>
      rows.all.filter((row) => row.label === label).length,
    inContext: (fn, overrides = {}) => {
      requestContext.set(overrides);
      return fn();
    },
    insertProbe: (label) => rows.save(ProbeRow.create(label)),
    onProbeChanged: (next) => {
      handler = async (event) => {
        await next(event);
      };
    },
    uow,
    withoutContext: new FakeUnitOfWork({
      requestContext: FakeRequestContext.inactive(),
    }),
  };
});

describe("FakeUnitOfWork (fake-only helpers)", () => {
  it("exposes the topic and the Kafka headers of each committed event", async () => {
    const tenantId = "0190a5d2-6f1e-7c3a-9b4d-000000000001";
    const uow = new FakeUnitOfWork({
      requestContext: new FakeRequestContext({ tenantId }),
    });

    await uow.execute(() => {
      uow.addIntegrationEvent(probeCreated, {
        aggregateId: "0190a5d2-6f1e-7c3a-9b4d-000000000002",
        aggregateVersion: 1,
        payload: { label: "x" },
      });
      return Promise.resolve(right(undefined));
    });

    const [event] = uow.publishedEvents;
    expect(event?.topic).toBe("testing.probe.created.v1");
    expect(event?.headers).toMatchObject({
      "event-name": "testing.probe.created.v1",
      "schema-version": "2",
      "tenant-id": tenantId,
    });
    expect(uow.eventsNamed("testing.probe.created.v1")).toEqual([
      event?.envelope,
    ]);
    expect(uow.eventsNamed("other.thing.happened.v1")).toEqual([]);
  });

  it("rolls back repositories enlisted after construction", async () => {
    const rows = new InMemoryRepository<ProbeRow>();
    const uow = new FakeUnitOfWork();
    uow.enlist(rows);

    await uow
      .execute(async () => {
        await rows.save(ProbeRow.create("late"));
        throw new Error("boom");
      })
      .catch(() => undefined);

    expect(rows.all).toEqual([]);
  });

  it("creates its own dispatcher and an active user context by default", () => {
    const uow = new FakeUnitOfWork();

    expect(uow.dispatcher).toBeInstanceOf(DomainEventDispatcher);
    expect(uow.requestContext.current()).toMatchObject({
      actor: { actorType: "USER" },
      tenantId: null,
    });
  });
});
