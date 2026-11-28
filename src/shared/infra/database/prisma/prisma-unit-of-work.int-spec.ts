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
import { z } from "zod";
import {
  type RequestContext,
  RequestContextNotActiveError,
} from "@/shared/application/context/request-context.port";
import {
  DomainEventDispatchLimitError,
  InvalidIntegrationEventError,
  UnitOfWork,
  UnitOfWorkNotActiveError,
  UnitOfWorkRollbackOnlyError,
} from "@/shared/application/unit-of-work";
import { defineIntegrationEventContract } from "@/shared/contracts/events/define-integration-event-contract";
import { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { ConcurrencyError } from "@/shared/core/errors/common-errors";
import { BaseDomainEvent } from "@/shared/core/events/domain-event";
import { DomainEventDispatcher } from "@/shared/core/events/domain-event-dispatcher";
import { left, right } from "@/shared/core/logic/either";
import { EnvModule } from "@/shared/infra/config/env.module";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { getTestSchema, withOwnerClient } from "@/test/support/postgres";
import { OptimisticLockException } from "../optimistic-lock.exception";
import { UnitOfWorkModule } from "../unit-of-work.module";
import { PrismaModule } from "./prisma.module";
import { PrismaService } from "./prisma.service";
import { MAX_DISPATCH_ROUNDS } from "./prisma-unit-of-work";

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const TRACEPARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

const probeCreated = defineIntegrationEventContract({
  eventName: "testing.probe.created.v1",
  payloadSchema: z.object({ label: z.string().min(1) }),
  schemaVersion: 2,
});

class ProbeChanged extends BaseDomainEvent<"probe.changed"> {
  readonly eventName = "probe.changed";

  constructor(aggregateId: UniqueEntityID) {
    super(aggregateId);
  }
}

class Probe extends AggregateRoot<Record<string, never>> {
  static create(): Probe {
    return new Probe({});
  }

  change(): void {
    this.addDomainEvent(new ProbeChanged(this.id));
  }
}

const USER_ACTOR = {
  actorId: UniqueEntityID.create().toString(),
  actorType: "USER",
  ipAddress: "203.0.113.7",
  userAgent: "vitest",
} as const;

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
      .register("probe.changed", (event) =>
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

  describe("atomicity", () => {
    it("rolls back the row and the outbox when the work throws", async () => {
      const aggregateId = UniqueEntityID.create().toString();

      await expect(
        inContext(() =>
          uow.execute(async () => {
            await insertProbe("throws");
            uow.addIntegrationEvent(probeCreated, {
              aggregateId,
              aggregateVersion: 1,
              payload: { label: "throws" },
            });
            throw new Error("boom");
          })
        )
      ).rejects.toThrow("boom");

      await expect(countProbes("throws")).resolves.toBe(0);
      await expect(outboxOf(aggregateId)).resolves.toEqual([]);
    });

    it("rolls back on Left and returns the same Left", async () => {
      const failure = { code: "TEST.REJECTED" };

      const result = await inContext(() =>
        uow.execute(async () => {
          await insertProbe("left");
          return left(failure);
        })
      );

      expect(result.isLeft() && result.value).toBe(failure);
      await expect(countProbes("left")).resolves.toBe(0);
    });

    it("commits on Right and returns its value", async () => {
      const result = await inContext(() =>
        uow.execute(async () => right(await insertProbe("right")))
      );

      expect(result.isRight() && result.value).toMatch(UUID_V7);
      await expect(countProbes("right")).resolves.toBe(1);
    });

    it("turns an OptimisticLockException into left(ConcurrencyError) and rolls back", async () => {
      const id = UniqueEntityID.create().toString();

      const result = await inContext(() =>
        uow.execute(async () => {
          await insertProbe("conflict");
          throw new OptimisticLockException("Probe", id, 3);
        })
      );

      expect(result.isLeft()).toBe(true);
      expect(result.value).toBeInstanceOf(ConcurrencyError);
      expect(result.value).toMatchObject({
        args: { id, resource: "Probe" },
        code: "COMMON.CONCURRENCY_CONFLICT",
      });
      await expect(countProbes("conflict")).resolves.toBe(0);
    });
  });

  describe("Domain Events", () => {
    it("runs handlers in the same transaction", async () => {
      onProbeChanged = async () => {
        await insertProbe("from-handler");
      };

      await inContext(() =>
        uow.execute(() => {
          const probe = Probe.create();
          probe.change();
          uow.track(probe);
          return Promise.resolve(right(undefined));
        })
      );

      await expect(countProbes("from-handler")).resolves.toBe(1);
    });

    it("undoes the work when a handler fails", async () => {
      onProbeChanged = async () => {
        await insertProbe("handler-before-fail");
        throw new Error("handler failed");
      };

      await expect(
        inContext(() =>
          uow.execute(async () => {
            await insertProbe("work-before-handler-fail");
            const probe = Probe.create();
            probe.change();
            uow.track(probe);
            return right(undefined);
          })
        )
      ).rejects.toThrow("handler failed");

      await expect(countProbes("work-before-handler-fail")).resolves.toBe(0);
      await expect(countProbes("handler-before-fail")).resolves.toBe(0);
    });

    it("re-dispatches events raised by handlers on other tracked aggregates", async () => {
      const first = Probe.create();
      const second = Probe.create();
      const handled: string[] = [];
      onProbeChanged = (event) => {
        handled.push(event.aggregateId.toString());
        if (event.aggregateId.equals(first.id)) {
          second.change();
        }
        return Promise.resolve();
      };

      await inContext(() =>
        uow.execute(() => {
          uow.track(first);
          uow.track(second);
          first.change();
          return Promise.resolve(right(undefined));
        })
      );

      expect(handled).toEqual([first.id.toString(), second.id.toString()]);
    });

    it("stops a handler cycle at the dispatch limit with a clear error", async () => {
      const probe = Probe.create();
      let rounds = 0;
      onProbeChanged = () => {
        rounds += 1;
        probe.change();
        return Promise.resolve();
      };

      await expect(
        inContext(() =>
          uow.execute(async () => {
            await insertProbe("cycle");
            uow.track(probe);
            probe.change();
            return right(undefined);
          })
        )
      ).rejects.toBeInstanceOf(DomainEventDispatchLimitError);

      expect(rounds).toBe(MAX_DISPATCH_ROUNDS);
      await expect(countProbes("cycle")).resolves.toBe(0);
    });
  });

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
    it("writes the full envelope validated by the contract as a PENDING row", async () => {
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
        eventVersion: 2,
        status: "PENDING",
        topic: "testing.probe.created.v1",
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
      expect(row?.headers).toEqual({
        "correlation-id": correlationId,
        "event-id": row?.id,
        "event-name": "testing.probe.created.v1",
        "schema-version": "2",
        "tenant-id": orgA,
      });
    });

    it("rolls back and throws (not Left) when the payload breaks the contract", async () => {
      await expect(
        inContext(() =>
          uow.execute(async () => {
            await insertProbe("invalid-payload");
            uow.addIntegrationEvent(probeCreated, {
              aggregateId: UniqueEntityID.create().toString(),
              aggregateVersion: 1,
              payload: { label: "" },
            });
            return right(undefined);
          })
        )
      ).rejects.toBeInstanceOf(InvalidIntegrationEventError);

      await expect(countProbes("invalid-payload")).resolves.toBe(0);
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

      it("fills traceparent in the envelope and the headers", async () => {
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
        expect(row?.headers).toMatchObject({ traceparent: TRACEPARENT });
      });
    });
  });

  describe("pg_notify('outbox_new_event')", () => {
    let listener: pg.Client;
    let notifications: string[];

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
        notifications.push(message.channel);
      });
      await listener.query("LISTEN outbox_new_event");
    });

    beforeEach(() => {
      notifications = [];
    });

    afterAll(async () => {
      await listener?.end();
    });

    it("notifies once per transaction, only after the commit", async () => {
      await inContext(() =>
        uow.execute(async () => {
          addEvent();
          addEvent();
          // Still inside the transaction: nothing delivered yet.
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(notifications).toEqual([]);
          return right(undefined);
        })
      );

      await waitFor(() => notifications.length > 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(notifications).toEqual(["outbox_new_event"]);
    });

    it("does not notify when the transaction is rolled back after pg_notify", async () => {
      // The outer level returns Right after a nested Left: the UoW writes the
      // outbox and calls pg_notify, then rolls back as rollback-only.
      await expect(
        inContext(() =>
          uow.execute(async () => {
            addEvent();
            await uow.execute(async () => left("inner failure"));
            return right(undefined);
          })
        )
      ).rejects.toBeInstanceOf(UnitOfWorkRollbackOnlyError);

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(notifications).toEqual([]);
    });

    it("does not notify when there are no Integration Events", async () => {
      await inContext(() => uow.execute(async () => right(undefined)));

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(notifications).toEqual([]);
    });
  });

  describe("nested execute (ADR-0030, 5A)", () => {
    const txid = async () => {
      const [row] = await prisma.client.$queryRaw<
        { id: string }[]
      >`SELECT txid_current()::text AS id`;
      return row?.id;
    };

    it("joins the outer transaction and commits once", async () => {
      const aggregateId = UniqueEntityID.create().toString();
      const event = {
        aggregateId,
        aggregateVersion: 1,
        payload: { label: "nested" },
      };

      const ids = await inContext(() =>
        uow.execute(async () => {
          const outer = await txid();
          await insertProbe("nested");
          uow.addIntegrationEvent(probeCreated, event);
          const inner = await uow.execute(async () => {
            await insertProbe("nested");
            uow.addIntegrationEvent(probeCreated, event);
            return right(await txid());
          });
          return right([outer, inner.value]);
        })
      );

      const [outer, inner] = ids.isRight() ? ids.value : [];
      expect(outer).toBeDefined();
      expect(inner).toBe(outer);
      await expect(countProbes("nested")).resolves.toBe(2);
      await expect(outboxOf(aggregateId)).resolves.toHaveLength(2);
    });

    it("returns the inner Left to the outer level and rolls everything back", async () => {
      await expect(
        inContext(() =>
          uow.execute(async () => {
            await insertProbe("nested-left");
            const inner = await uow.execute(async () => {
              await insertProbe("nested-left");
              return left("inner failure");
            });
            expect(inner.value).toBe("inner failure");
            return right(undefined);
          })
        )
      ).rejects.toBeInstanceOf(UnitOfWorkRollbackOnlyError);

      await expect(countProbes("nested-left")).resolves.toBe(0);
    });

    it("rolls back without UnitOfWorkRollbackOnlyError when the outer level propagates the Left", async () => {
      const result = await inContext(() =>
        uow.execute(async () => {
          await insertProbe("nested-propagated");
          return uow.execute(async () => left("inner failure"));
        })
      );

      expect(result.value).toBe("inner failure");
      await expect(countProbes("nested-propagated")).resolves.toBe(0);
    });
  });

  describe("misuse (programming errors)", () => {
    it("requires a RequestContext", async () => {
      await expect(uow.execute(async () => right(undefined))).rejects.toThrow(
        RequestContextNotActiveError
      );
    });

    it("rejects track and addIntegrationEvent outside execute", () => {
      expect(() => uow.track(Probe.create())).toThrow(UnitOfWorkNotActiveError);
      expect(() =>
        uow.addIntegrationEvent(probeCreated, {
          aggregateId: UniqueEntityID.create().toString(),
          aggregateVersion: 1,
          payload: { label: "outside" },
        })
      ).toThrow(UnitOfWorkNotActiveError);
    });

    it("keeps repositories on the root client outside execute", async () => {
      await insertProbe("outside-uow");
      await expect(countProbes("outside-uow")).resolves.toBe(1);
    });
  });
});
