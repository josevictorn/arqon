import { Global, Module } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { propagation, type TextMapPropagator } from "@opentelemetry/api";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import type { RequestContext } from "@/shared/application/context/request-context.port";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import {
  UnitOfWork,
  UnitOfWorkRollbackOnlyError,
} from "@/shared/application/unit-of-work";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { DomainEventDispatcher } from "@/shared/core/events/domain-event-dispatcher";
import { left, right } from "@/shared/core/logic/either";
import { EnvModule } from "@/shared/infra/config/env.module";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import type { EventDeliveryDraft } from "@/shared/infra/messaging/build-event-deliveries";
import { OUTBOX_CHANNEL } from "@/shared/infra/messaging/outbox-channel";
import {
  describeUnitOfWorkContract,
  PROBE_CHANGED,
  ProbeChanged,
  probeCreated,
  probeIgnored,
  unitOfWorkContractSubscriptions,
} from "@/test/contracts/unit-of-work.contract";
import { getTestSchema, withOwnerClient } from "@/test/support/postgres";
import { UnitOfWorkModule } from "../unit-of-work.module";
import { PrismaModule } from "./prisma.module";
import { PrismaService } from "./prisma.service";
import { PrismaUnitOfWork } from "./prisma-unit-of-work";

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const TRACEPARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

const USER_ACTOR = {
  actorId: UniqueEntityID.create().toString(),
  actorType: "USER",
  ipAddress: "203.0.113.7",
  userAgent: "vitest",
} as const;

/** Stands in for the `MessagingModule`: consumers known without decorators. */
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
class ContractSubscriptionsModule {}

interface DeliveryRow extends EventDeliveryDraft {
  readonly attempts: number;
  readonly id: string;
  readonly status: string;
}

/** Read by the owner, straight from the table. */
const deliveryRowsOf = (aggregateId: string): Promise<DeliveryRow[]> =>
  withOwnerClient(getTestSchema().migrationUrl, async (owner) => {
    const { rows } = await owner.query<DeliveryRow>(
      `SELECT d.id, d.consumer, d.status::text AS status, d.attempts,
              d.event_id AS "eventId", d.ordering_key AS "orderingKey",
              o.event_name AS "eventName"
         FROM event_deliveries d
         JOIN outbox_events o ON o.id = d.event_id
        WHERE o.aggregate_id = $1
        ORDER BY d.seq`,
      [aggregateId]
    );
    return rows;
  });

describe("PrismaUnitOfWork (int)", () => {
  let moduleRef: TestingModule;
  let uow: UnitOfWork;
  let prisma: PrismaService;
  let als: AlsRequestContext;
  let onProbeChanged: (event: ProbeChanged) => Promise<void>;

  const orgA = UniqueEntityID.create().toString();

  const inContext = <T>(
    fn: () => T,
    overrides: Partial<RequestContext> = {}
  ): T =>
    als.run(
      {
        actor: USER_ACTOR,
        correlationId: `corr-${UniqueEntityID.create().toString()}`,
        tenantId: null,
        ...overrides,
      },
      fn
    );

  const insertProbe = async (label: string) => {
    const id = UniqueEntityID.create().toString();
    await prisma.client
      .$executeRaw`INSERT INTO uow_probe (id, label) VALUES (${id}::uuid, ${label})`;
    return id;
  };

  const countProbes = async (label: string) => {
    const [row] = await prisma.rootClient.$queryRaw<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM uow_probe WHERE label = ${label}`;
    return row?.count;
  };

  const outboxOf = (aggregateId: string) =>
    prisma.rootClient.outboxEvent.findMany({ where: { aggregateId } });

  const currentTenantSetting = async () => {
    const [row] = await prisma.client.$queryRaw<
      { value: string | null }[]
    >`SELECT current_setting('app.current_tenant_id', true) AS value`;
    return row?.value;
  };

  beforeAll(async () => {
    await withOwnerClient(getTestSchema().migrationUrl, (owner) =>
      owner.query(
        "CREATE TABLE uow_probe (id uuid PRIMARY KEY, label text NOT NULL)"
      )
    );
    moduleRef = await Test.createTestingModule({
      imports: [
        EnvModule,
        RequestContextModule,
        PrismaModule,
        ContractSubscriptionsModule,
        UnitOfWorkModule,
      ],
    }).compile();
    await moduleRef.init();
    uow = moduleRef.get(UnitOfWork);
    prisma = moduleRef.get(PrismaService);
    als = moduleRef.get(AlsRequestContext);
    // The dispatcher is a singleton without `unregister`: one handler that
    // delegates to whatever the current test sets.
    moduleRef
      .get(DomainEventDispatcher)
      .register(PROBE_CHANGED, (event) =>
        event instanceof ProbeChanged
          ? onProbeChanged(event)
          : Promise.resolve()
      );
  });

  beforeEach(() => {
    onProbeChanged = async () => {
      /* no handler by default */
    };
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  // T3.11: the behaviour shared with the FakeUnitOfWork.
  describeUnitOfWorkContract("PrismaUnitOfWork", () => ({
    committedDeliveries: async (aggregateId) =>
      (await deliveryRowsOf(aggregateId)).map(
        ({ consumer, eventId, eventName, orderingKey }) => ({
          consumer,
          eventId,
          eventName,
          orderingKey,
        })
      ),
    committedEvents: async (aggregateId) =>
      (await outboxOf(aggregateId)).map((row) => {
        const contract =
          row.eventName === probeIgnored.eventName
            ? probeIgnored
            : probeCreated;
        const envelope = contract.parse(row.payload);
        if (envelope.isLeft()) {
          throw envelope.value;
        }
        return envelope.value;
      }),
    countProbes: async (label) => (await countProbes(label)) ?? 0,
    inContext: (fn, overrides) => inContext(fn, overrides),
    insertProbe: async (label) => {
      await insertProbe(label);
    },
    onProbeChanged: (handler) => {
      onProbeChanged = handler;
    },
    uow,
    withoutContext: uow,
  }));

  describe("tenant for RLS (ADR-0017)", () => {
    it("sets app.current_tenant_id from the context, LOCAL to the transaction", async () => {
      const inside = await inContext(
        () => uow.execute(async () => right(await currentTenantSetting())),
        { tenantId: orgA }
      );
      const next = await inContext(() =>
        uow.execute(async () => right(await currentTenantSetting()))
      );

      expect(inside.value).toBe(orgA);
      expect(next.value).not.toBe(orgA);
    });

    it("uses SYSTEM_BYPASS for runAsSystem", async () => {
      const result = await als.runAsSystem(() =>
        uow.execute(async () => right(await currentTenantSetting()))
      );

      expect(result.value).toBe("SYSTEM_BYPASS");
    });
  });

  describe("Outbox", () => {
    it("writes the full envelope validated by the contract", async () => {
      const aggregateId = UniqueEntityID.create().toString();
      const correlationId = `corr-${UniqueEntityID.create().toString()}`;

      await inContext(
        () =>
          uow.execute(() => {
            uow.addIntegrationEvent(probeCreated, {
              aggregateId,
              aggregateVersion: 1,
              payload: { label: "outbox" },
            });
            return Promise.resolve(right(undefined));
          }),
        { correlationId, tenantId: orgA }
      );

      const [row, ...rest] = await outboxOf(aggregateId);
      expect(rest).toEqual([]);
      expect(row?.id).toMatch(UUID_V7);
      expect(row).toMatchObject({
        eventName: "testing.probe.created.v1",
        eventVersion: 2,
      });
      expect(probeCreated.parse(row?.payload).isRight()).toBe(true);
      expect(row?.payload).toEqual({
        actor: USER_ACTOR,
        aggregateId,
        aggregateVersion: 1,
        correlationId,
        eventId: row?.id,
        eventName: "testing.probe.created.v1",
        occurredAt: row?.occurredAt.toISOString(),
        payload: { label: "outbox" },
        schemaVersion: 2,
        tenantId: orgA,
        traceparent: null,
      });
    });

    describe("with an active OpenTelemetry propagator", () => {
      const fakePropagator: TextMapPropagator = {
        extract: (context) => context,
        fields: () => ["traceparent"],
        inject: (_context, carrier, setter) => {
          setter.set(carrier, "traceparent", TRACEPARENT);
        },
      };

      beforeEach(() => {
        propagation.setGlobalPropagator(fakePropagator);
      });

      afterEach(() => {
        propagation.disable();
      });

      it("fills traceparent in the envelope", async () => {
        const aggregateId = UniqueEntityID.create().toString();

        await inContext(() =>
          uow.execute(() => {
            uow.addIntegrationEvent(probeCreated, {
              aggregateId,
              aggregateVersion: 1,
              payload: { label: "traced" },
            });
            return Promise.resolve(right(undefined));
          })
        );

        const [row] = await outboxOf(aggregateId);
        expect(row?.payload).toMatchObject({ traceparent: TRACEPARENT });
      });
    });
  });

  describe("event_deliveries", () => {
    it("writes PENDING rows with UUIDv7 ids, never attempted", async () => {
      const aggregateId = UniqueEntityID.create().toString();

      await inContext(() =>
        uow.execute(() => {
          uow.addIntegrationEvent(probeCreated, {
            aggregateId,
            aggregateVersion: 1,
            payload: { label: "delivery" },
          });
          return Promise.resolve(right(undefined));
        })
      );

      const rows = await deliveryRowsOf(aggregateId);
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.id).toMatch(UUID_V7);
        expect(row).toMatchObject({ attempts: 0, status: "PENDING" });
      }
    });
  });

  describe("pg_notify('outbox_new_event')", () => {
    let listener: pg.Client;
    let received: pg.Notification[];
    let ownPids: Set<number>;

    /**
     * `NOTIFY` reaches the whole database, so the listener also hears the test
     * files running in parallel: keep what our transactions sent.
     */
    const notifications = () =>
      received
        .filter(({ processId }) => ownPids.has(processId))
        .map(({ channel }) => channel);

    /** Call it inside each transaction under test. */
    const trackPid = async () => {
      const [row] = await prisma.client.$queryRaw<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      ownPids.add(row?.pid as number);
    };

    const waitFor = async (condition: () => boolean, timeoutMs = 2000) => {
      const start = Date.now();
      while (!condition() && Date.now() - start < timeoutMs) {
        // biome-ignore lint/performance/noAwaitInLoops: polling the LISTEN client.
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    const addEvent = () =>
      uow.addIntegrationEvent(probeCreated, {
        aggregateId: UniqueEntityID.create().toString(),
        aggregateVersion: 1,
        payload: { label: "notify" },
      });

    beforeAll(async () => {
      const url = new URL(getTestSchema().databaseUrl);
      url.searchParams.delete("schema");
      listener = new pg.Client({ connectionString: url.toString() });
      await listener.connect();
      listener.on("notification", (message) => {
        received.push(message);
      });
      await listener.query(`LISTEN ${OUTBOX_CHANNEL}`);
    });

    beforeEach(() => {
      received = [];
      ownPids = new Set();
    });

    afterAll(async () => {
      await listener?.end();
    });

    it("notifies once per transaction, only after the commit", async () => {
      await inContext(() =>
        uow.execute(async () => {
          await trackPid();
          addEvent();
          addEvent();
          // Still inside the transaction: nothing delivered yet.
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(notifications()).toEqual([]);
          return right(undefined);
        })
      );

      await waitFor(() => notifications().length > 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(notifications()).toEqual([OUTBOX_CHANNEL]);
    });

    it("does not notify when the transaction is rolled back after pg_notify", async () => {
      // The outer level returns Right after a nested Left: the UoW writes the
      // outbox and the deliveries, calls pg_notify, then rolls back as rollback-only.
      await expect(
        inContext(() =>
          uow.execute(async () => {
            await trackPid();
            addEvent();
            await uow.execute(async () => left("inner failure"));
            return right(undefined);
          })
        )
      ).rejects.toBeInstanceOf(UnitOfWorkRollbackOnlyError);

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(notifications()).toEqual([]);
    });

    it("does not notify when nobody consumes the event", async () => {
      const aggregateId = UniqueEntityID.create().toString();
      await inContext(() =>
        uow.execute(async () => {
          await trackPid();
          uow.addIntegrationEvent(probeIgnored, {
            aggregateId,
            aggregateVersion: 1,
            payload: { label: "ignored" },
          });
          return right(undefined);
        })
      );

      await expect(outboxOf(aggregateId)).resolves.toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(notifications()).toEqual([]);
    });

    it("does not notify when there are no Integration Events", async () => {
      await inContext(() => uow.execute(async () => right(await trackPid())));

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(notifications()).toEqual([]);
    });
  });

  describe("Prisma specifics", () => {
    const txid = async () => {
      const [row] = await prisma.client.$queryRaw<
        { id: string }[]
      >`SELECT txid_current()::text AS id`;
      return row?.id;
    };

    it("runs a nested execute in the same database transaction (ADR-0030, 5A)", async () => {
      const ids = await inContext(() =>
        uow.execute(async () => {
          const outer = await txid();
          const inner = await uow.execute(async () => right(await txid()));
          return right([outer, inner.value]);
        })
      );

      const [outer, inner] = ids.isRight() ? ids.value : [];
      expect(outer).toBeDefined();
      expect(inner).toBe(outer);
    });

    it("lets executeWithTimeout outlive the 5 s of Prisma", async () => {
      await inContext(() =>
        moduleRef.get(PrismaUnitOfWork).executeWithTimeout(10_000, async () => {
          await new Promise((resolve) => setTimeout(resolve, 5500));
          return right(await insertProbe("slow-uow"));
        })
      );

      await expect(countProbes("slow-uow")).resolves.toBe(1);
    }, 15_000);

    it("keeps repositories on the root client outside execute", async () => {
      await insertProbe("outside-uow");
      await expect(countProbes("outside-uow")).resolves.toBe(1);
    });
  });
});
