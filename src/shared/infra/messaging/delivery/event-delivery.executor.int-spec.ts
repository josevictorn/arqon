import { Test, type TestingModule } from "@nestjs/testing";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  type RequestContext,
  RequestContextPort,
} from "@/shared/application/context/request-context.port";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import { NonRetryableEventError } from "@/shared/application/messaging/non-retryable-event.error";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { left, right } from "@/shared/core/logic/either";
import { EnvModule } from "@/shared/infra/config/env.module";
import { EnvService } from "@/shared/infra/config/env.service";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { UnitOfWorkModule } from "@/shared/infra/database/unit-of-work.module";
import { LoggingModule } from "@/shared/infra/observability/logging/logging.module";
import { LOG_DESTINATION } from "@/shared/infra/observability/logging/root-logger";
import { drainEventDeliveries } from "@/test/support/drain-event-deliveries";
import { ScriptedWidgetConsumer } from "@/test/support/event-consumer-fixtures";
import { widgetCreatedV1 } from "@/test/support/event-contracts/widget-events.contract";
import { LogCapture } from "@/test/support/log-capture";
import { getTestSchema, withOwnerClient } from "@/test/support/postgres";
import { MessagingModule } from "../messaging.module";
import { EventDeliveryQueue } from "./event-delivery.queue";

const HANDLER_TIMEOUT_MS = 1000;
const CONSUMER = "example.widget-scripted";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ownerQuery = async <T extends object>(
  sql: string,
  values: unknown[] = []
): Promise<T[]> =>
  withOwnerClient(getTestSchema().migrationUrl, async (owner) => {
    const { rows } = await owner.query<T>(sql, values);
    return rows;
  });

interface DeliveryRow {
  readonly attempts: number;
  readonly due: boolean;
  readonly lastError: string | null;
  readonly status: string;
}

const deliveries = () =>
  ownerQuery<DeliveryRow>(
    `SELECT attempts, status::text AS status, last_error AS "lastError",
            next_attempt_at <= now() AS due
       FROM event_deliveries ORDER BY seq`
  );

const effects = async () =>
  (await ownerQuery<{ label: string }>("SELECT label FROM delivery_probe")).map(
    ({ label }) => label
  );

describe("EventDeliveryExecutor (int)", () => {
  const capture = new LogCapture();
  let moduleRef: TestingModule;
  let consumer: ScriptedWidgetConsumer;
  let prisma: PrismaService;
  let uow: UnitOfWork;

  const organizationId = UniqueEntityID.create().toString();
  const correlationId = "corr-delivery-executor";

  /** What a Command does: one event, so one delivery. */
  const publish = () =>
    moduleRef.get(AlsRequestContext).run(
      {
        actor: {
          actorId: UniqueEntityID.create().toString(),
          actorType: "USER",
          ipAddress: null,
          userAgent: null,
        },
        correlationId,
        tenantId: organizationId,
      },
      () =>
        uow.execute(() => {
          uow.addIntegrationEvent(widgetCreatedV1, {
            aggregateId: UniqueEntityID.create().toString(),
            aggregateVersion: 1,
            payload: { organizationId, title: "Widget" },
          });
          return Promise.resolve(right(undefined));
        })
    );

  const insertEffect = (label: string) =>
    prisma.client
      .$executeRaw`INSERT INTO delivery_probe (label) VALUES (${label})`;

  beforeAll(async () => {
    await ownerQuery("CREATE TABLE delivery_probe (label text NOT NULL)");
    vi.stubEnv("EVENT_HANDLER_TIMEOUT_MS", String(HANDLER_TIMEOUT_MS));
    vi.stubEnv("LOG_LEVEL", "info");
    moduleRef = await Test.createTestingModule({
      imports: [
        EnvModule,
        PrismaModule,
        RequestContextModule,
        LoggingModule,
        UnitOfWorkModule,
        MessagingModule,
      ],
      providers: [ScriptedWidgetConsumer],
    })
      .overrideProvider(LOG_DESTINATION)
      .useValue(capture.stream)
      .compile();
    await moduleRef.init();
    consumer = moduleRef.get(ScriptedWidgetConsumer);
    prisma = moduleRef.get(PrismaService);
    uow = moduleRef.get(UnitOfWork);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await moduleRef?.close();
  });

  beforeEach(async () => {
    await ownerQuery("DELETE FROM event_deliveries");
    await ownerQuery("DELETE FROM outbox_events");
    await ownerQuery("DELETE FROM delivery_probe");
    capture.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("success", () => {
    it("commits the effect and the DELETE of the delivery together", async () => {
      const txids: unknown[] = [];
      consumer.script = async () => {
        await insertEffect("done");
        txids.push(
          await prisma.client.$queryRaw`SELECT txid_current()::text AS id`
        );
        // Uncommitted: nobody else sees the effect nor the DELETE yet.
        expect(await effects()).toEqual([]);
        return right(undefined);
      };
      await publish();

      await expect(drainEventDeliveries(moduleRef)).resolves.toBe(1);

      expect(await effects()).toEqual(["done"]);
      expect(await deliveries()).toEqual([]);
      const [row] = await ownerQuery<{ id: string }>(
        "SELECT xmin::text AS id FROM delivery_probe"
      );
      expect(txids).toEqual([[{ id: row?.id }]]);
    });

    it("runs as SYSTEM, with the tenant and correlation id of the envelope", async () => {
      let seen: RequestContext | undefined;
      let info: unknown;
      let tenantSetting: unknown;
      consumer.script = async (event, delivery) => {
        seen = moduleRef.get(RequestContextPort).current();
        info = {
          ...delivery,
          isAggregate: delivery.orderingKey === event.aggregateId,
        };
        tenantSetting = await prisma.client
          .$queryRaw`SELECT current_setting('app.current_tenant_id', true) AS value`;
        return right(undefined);
      };
      await publish();

      await drainEventDeliveries(moduleRef);

      expect(seen).toMatchObject({
        actor: { actorId: null, actorType: "SYSTEM" },
        correlationId,
        tenantId: organizationId,
      });
      expect(info).toMatchObject({
        attempt: 1,
        consumer: CONSUMER,
        isAggregate: true,
      });
      expect(tenantSetting).toEqual([{ value: "SYSTEM_BYPASS" }]);
    });

    it("joins an execute of the handler to the transaction of the delivery", async () => {
      const transactions = vi.spyOn(prisma.rootClient, "$transaction");
      await publish();
      transactions.mockClear();
      consumer.script = () =>
        uow.execute(async () => right(await insertEffect("nested")));

      await drainEventDeliveries(moduleRef);

      expect(transactions).toHaveBeenCalledTimes(1);
      expect(await effects()).toEqual(["nested"]);
      expect(await deliveries()).toEqual([]);
    });
  });

  describe("retryable failure", () => {
    it("undoes the effect of a handler that throws, then applies it once", async () => {
      consumer.script = async (_event, { attempt }) => {
        await insertEffect(`attempt-${attempt}`);
        if (attempt === 1) {
          throw new Error("boom");
        }
        return right(undefined);
      };
      await publish();

      await drainEventDeliveries(moduleRef);

      expect(await effects()).toEqual([]);
      expect(await deliveries()).toEqual([
        { attempts: 1, due: false, lastError: "Error", status: "PENDING" },
      ]);

      await drainEventDeliveries(moduleRef, { skipBackoff: true });

      expect(await effects()).toEqual(["attempt-2"]);
      expect(await deliveries()).toEqual([]);
    });

    it("undoes the effect of a handler that returns Left", async () => {
      consumer.script = async () => {
        await insertEffect("left");
        return left(new Error("not yet"));
      };
      await publish();

      await drainEventDeliveries(moduleRef);

      expect(await effects()).toEqual([]);
      expect(await deliveries()).toMatchObject([
        { attempts: 1, due: false, status: "PENDING" },
      ]);
    });

    it("becomes FAILED after EVENT_DELIVERY_MAX_ATTEMPTS", async () => {
      const max = moduleRef.get(EnvService).get("EVENT_DELIVERY_MAX_ATTEMPTS");
      consumer.script = () => Promise.resolve(left(new Error("never")));
      await publish();

      await expect(
        drainEventDeliveries(moduleRef, { skipBackoff: true })
      ).resolves.toBe(max);

      expect(await deliveries()).toMatchObject([
        { attempts: max, status: "FAILED" },
      ]);
    });
  });

  describe("timeout", () => {
    const TIMED_OUT = [
      {
        attempts: 1,
        due: false,
        lastError: "UnitOfWorkTimeoutError",
        status: "PENDING",
      },
    ];

    it("schedules a retry when the handler never settles", async () => {
      consumer.script = async () => {
        await insertEffect("hung");
        return new Promise(() => undefined);
      };
      await publish();

      await drainEventDeliveries(moduleRef);

      expect(await effects()).toEqual([]);
      expect(await deliveries()).toEqual(TIMED_OUT);
    });

    it("writes nothing when the handler goes on after the timeout", async () => {
      let late: Promise<unknown> | undefined;
      consumer.script = async () => {
        await sleep(HANDLER_TIMEOUT_MS + 300);
        late = insertEffect("late");
        await late;
        return right(undefined);
      };
      await publish();

      await drainEventDeliveries(moduleRef);
      await vi.waitFor(() => expect(late).toBeDefined());

      await expect(late).rejects.toThrow();
      expect(await effects()).toEqual([]);
      expect(await deliveries()).toEqual(TIMED_OUT);
    });

    it("cancels a query that is still running", async () => {
      consumer.script = async () => {
        await prisma.client.$executeRaw`SELECT pg_sleep(30)`;
        return right(undefined);
      };
      await publish();

      // Without the statement timeout, the rollback waits for the 30 s.
      await drainEventDeliveries(moduleRef);

      expect(await deliveries()).toMatchObject([
        { attempts: 1, due: false, status: "PENDING" },
      ]);
    });
  });

  describe("non-retryable failure", () => {
    const neverCalled = () => {
      const script = vi.fn(() => Promise.resolve(right(undefined)));
      consumer.script = script;
      return script;
    };

    it("becomes FAILED at once on NonRetryableEventError", async () => {
      consumer.script = async () => {
        await insertEffect("useless");
        throw new NonRetryableEventError("cannot be fixed");
      };
      await publish();

      await drainEventDeliveries(moduleRef);

      expect(await effects()).toEqual([]);
      expect(await deliveries()).toMatchObject([
        { attempts: 1, lastError: "NonRetryableEventError", status: "FAILED" },
      ]);
    });

    it("becomes FAILED at once on an invalid envelope", async () => {
      const script = neverCalled();
      await publish();
      await ownerQuery(
        `UPDATE outbox_events SET payload = payload - 'correlationId'`
      );

      await drainEventDeliveries(moduleRef);

      expect(script).not.toHaveBeenCalled();
      expect(await deliveries()).toMatchObject([
        {
          attempts: 1,
          lastError: expect.stringContaining("InvalidEventEnvelopeError <- "),
          status: "FAILED",
        },
      ]);
    });

    it("becomes FAILED at once when the consumer no longer handles the event", async () => {
      const script = neverCalled();
      await publish();
      await ownerQuery(
        "UPDATE outbox_events SET event_name = 'example.widget.gone.v1'"
      );

      await drainEventDeliveries(moduleRef);

      expect(script).not.toHaveBeenCalled();
      expect(await deliveries()).toMatchObject([
        {
          attempts: 1,
          lastError: "EventHandlerNotFoundError",
          status: "FAILED",
        },
      ]);
    });
  });

  it("undoes the effect and records nothing when the lease is lost", async () => {
    consumer.script = async () => {
      await insertEffect("stale");
      // Another worker claimed it meanwhile.
      await ownerQuery(
        "UPDATE event_deliveries SET attempts = attempts + 1, next_attempt_at = now() + interval '1 minute'"
      );
      return right(undefined);
    };
    await publish();

    await drainEventDeliveries(moduleRef);

    expect(await effects()).toEqual([]);
    expect(await deliveries()).toEqual([
      { attempts: 2, due: false, lastError: null, status: "PENDING" },
    ]);
  });

  it("drainEventDeliveries throws on a cycle of events", async () => {
    consumer.script = () => {
      uow.addIntegrationEvent(widgetCreatedV1, {
        aggregateId: UniqueEntityID.create().toString(),
        aggregateVersion: 1,
        payload: { organizationId, title: "Again" },
      });
      return Promise.resolve(right(undefined));
    };
    await publish();

    await expect(
      drainEventDeliveries(moduleRef, { maxRounds: 5 })
    ).rejects.toThrow("after 5 rounds");
  });

  describe("canonical log line (T4.12a)", () => {
    const deliveryLines = () =>
      capture.lines.filter(({ event }) =>
        String(event).startsWith("event.delivery.")
      );

    const identity = {
      attempt: 1,
      consumer: CONSUMER,
      correlationId,
      deliveryId: expect.any(String),
      durationMs: expect.any(Number),
      eventId: expect.any(String),
      eventName: widgetCreatedV1.eventName,
      schemaVersion: widgetCreatedV1.schemaVersion,
      tenantId: organizationId,
    };

    it("logs a success, with what the handler set but never over its own fields", async () => {
      consumer.script = () => {
        moduleRef
          .get(LogContextPort)
          .set({ consumer: "spoofed", widgetId: "w-1" });
        return Promise.resolve(right(undefined));
      };
      await publish();

      await drainEventDeliveries(moduleRef);

      expect(deliveryLines()).toEqual([
        expect.objectContaining({
          ...identity,
          event: "event.delivery.completed",
          level: "info",
          widgetId: "w-1",
        }),
      ]);
      expect(deliveryLines()[0]).not.toHaveProperty("error");
    });

    it("logs a retry with its date, without the message of the error", async () => {
      consumer.script = () =>
        Promise.resolve(left(new Error("ana@example.com is a duplicate")));
      await publish();

      await drainEventDeliveries(moduleRef);

      const [line] = deliveryLines();
      expect(deliveryLines()).toHaveLength(1);
      expect(line).toMatchObject({
        ...identity,
        error: "Error",
        event: "event.delivery.failed",
        level: "warn",
      });
      const [row] = await ownerQuery<{ nextAttemptAt: Date }>(
        `SELECT next_attempt_at AS "nextAttemptAt" FROM event_deliveries`
      );
      expect(line?.nextAttemptAt).toBe(row?.nextAttemptAt.toISOString());
      expect(line).not.toHaveProperty("err");
      expect(capture.raw).not.toContain("ana@example.com");
    });

    it("logs FAILED by attempts with the stack, once", async () => {
      const max = moduleRef.get(EnvService).get("EVENT_DELIVERY_MAX_ATTEMPTS");
      consumer.script = () => Promise.resolve(left(new Error("never")));
      await publish();

      await drainEventDeliveries(moduleRef, { skipBackoff: true });

      expect(deliveryLines().map(({ event }) => event)).toEqual([
        ...Array.from({ length: max - 1 }, () => "event.delivery.failed"),
        "event.delivery.dead",
      ]);
      expect(deliveryLines().at(-1)).toMatchObject({
        ...identity,
        attempt: max,
        err: { message: "never", stack: expect.any(String) },
        error: "Error",
        level: "error",
        reason: "max_attempts",
      });
    });

    it("logs an invalid envelope without trusting its fields", async () => {
      await publish();
      await ownerQuery(
        `UPDATE outbox_events SET payload = payload - 'correlationId'`
      );

      await drainEventDeliveries(moduleRef);

      expect(deliveryLines()).toEqual([
        expect.objectContaining({
          ...identity,
          correlationId: null,
          event: "event.delivery.dead",
          level: "error",
          reason: "invalid_envelope",
          schemaVersion: null,
          tenantId: null,
        }),
      ]);
    });

    it("logs a lost lease", async () => {
      consumer.script = async () => {
        await ownerQuery(
          "UPDATE event_deliveries SET attempts = attempts + 1, next_attempt_at = now() + interval '1 minute'"
        );
        return right(undefined);
      };
      await publish();

      await drainEventDeliveries(moduleRef);

      expect(deliveryLines()).toEqual([
        expect.objectContaining({
          ...identity,
          error: "DeliveryLeaseLostError",
          event: "event.delivery.lease_lost",
          level: "warn",
        }),
      ]);
    });

    it("keeps the error of the handler when the failure cannot be recorded", async () => {
      consumer.script = () => Promise.resolve(left(new TypeError("boom")));
      vi.spyOn(EventDeliveryQueue.prototype, "fail").mockRejectedValue(
        new Error("PostgreSQL is down")
      );
      await publish();

      await expect(drainEventDeliveries(moduleRef)).rejects.toThrow(
        "PostgreSQL is down"
      );

      expect(deliveryLines()).toEqual([
        expect.objectContaining({
          ...identity,
          error: "TypeError",
          event: "event.delivery.failed",
          nextAttemptAt: null,
        }),
      ]);
    });
  });
});
