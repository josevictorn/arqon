import { Test, type TestingModule } from "@nestjs/testing";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { right } from "@/shared/core/logic/either";
import { EnvModule } from "@/shared/infra/config/env.module";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { UnitOfWorkModule } from "@/shared/infra/database/unit-of-work.module";
import { LoggingModule } from "@/shared/infra/observability/logging/logging.module";
import { MetricsModule } from "@/shared/infra/observability/metrics/metrics.module";
import { ScriptedWidgetConsumer } from "@/test/support/event-consumer-fixtures";
import { widgetCreatedV1 } from "@/test/support/event-contracts/widget-events.contract";
import { getTestSchema, withOwnerClient } from "@/test/support/postgres";
import { MessagingModule } from "../messaging.module";
import { WorkersModule } from "../workers.module";
import { EventDeliveryQueue } from "./event-delivery.queue";

/** Far beyond every timeout below: only a notification delivers in time. */
const POLL_INTERVAL_MS = 60_000;
const BURST = 50;
/** `NOTIFY` is database-wide: other test files may wake this worker too. */
const MAX_EXTRA_ROUNDS = 10;

const ownerQuery = async <T extends object>(
  sql: string,
  values: unknown[] = []
): Promise<T[]> =>
  withOwnerClient(getTestSchema().migrationUrl, async (owner) => {
    const { rows } = await owner.query<T>(sql, values);
    return rows;
  });

describe("EventDeliveryListener (int)", () => {
  let moduleRef: TestingModule;
  let consumer: ScriptedWidgetConsumer;
  let applicationName = "";
  let handled: string[] = [];

  /** What a Command does: one commit, one event, one delivery. */
  const publish = async (): Promise<string> => {
    const uow = moduleRef.get(UnitOfWork);
    const aggregateId = UniqueEntityID.create().toString();
    await moduleRef.get(AlsRequestContext).runAsSystem(() =>
      uow.execute(() => {
        uow.addIntegrationEvent(widgetCreatedV1, {
          aggregateId,
          aggregateVersion: 1,
          payload: {
            organizationId: UniqueEntityID.create().toString(),
            title: "Widget",
          },
        });
        return Promise.resolve(right(undefined));
      })
    );
    return aggregateId;
  };

  const listenerPids = async (): Promise<number[]> =>
    (
      await ownerQuery<{ pid: number }>(
        `SELECT pid FROM pg_stat_activity
          WHERE application_name = $1 AND query LIKE 'LISTEN %'`,
        [applicationName]
      )
    ).map(({ pid }) => pid);

  const pendingCount = async (): Promise<number> =>
    (await ownerQuery("SELECT id FROM event_deliveries")).length;

  beforeAll(async () => {
    // Unique, so that no other test file loses its listener here. In `pg`, the
    // URL wins over the `application_name` of the config.
    applicationName = getTestSchema().name;
    const listenUrl = new URL(getTestSchema().databaseUrl);
    listenUrl.searchParams.set("application_name", applicationName);
    vi.stubEnv("DATABASE_LISTEN_URL", listenUrl.toString());
    vi.stubEnv("EVENT_WORKER_CONCURRENCY", "1");
    vi.stubEnv("EVENT_WORKER_POLL_INTERVAL_MS", String(POLL_INTERVAL_MS));
    moduleRef = await Test.createTestingModule({
      imports: [
        EnvModule,
        RequestContextModule,
        LoggingModule,
        MetricsModule,
        PrismaModule,
        UnitOfWorkModule,
        MessagingModule,
        WorkersModule,
      ],
      providers: [ScriptedWidgetConsumer],
    }).compile();
    await moduleRef.init();
    consumer = moduleRef.get(ScriptedWidgetConsumer);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await moduleRef?.close();
  });

  beforeEach(async () => {
    handled = [];
    consumer.script = ({ aggregateId }) => {
      handled.push(aggregateId);
      return Promise.resolve(right(undefined));
    };
    await vi.waitFor(async () => expect(await listenerPids()).toHaveLength(1), {
      timeout: 5000,
    });
  });

  it("delivers right after the commit, long before the poll", async () => {
    const aggregateId = await publish();

    await vi.waitFor(() => expect(handled).toEqual([aggregateId]), {
      timeout: 3000,
    });
  });

  it("reconnects after losing the connection and delivers what it missed", async () => {
    const [before] = await listenerPids();
    await ownerQuery("SELECT pg_terminate_backend($1::int)", [before]);
    await vi.waitFor(async () => expect(await listenerPids()).toEqual([]));

    const aggregateId = await publish();
    // Still down after the commit: its notification reached nobody.
    expect(await listenerPids()).toEqual([]);
    expect(handled).toEqual([]);

    await vi.waitFor(() => expect(handled).toEqual([aggregateId]), {
      timeout: 8000,
    });
    const after = await listenerPids();
    expect(after).toHaveLength(1);
    expect(after).not.toEqual([before]);
  }, 15_000);

  it("turns a burst of commits into few extra rounds", async () => {
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    consumer.script = async ({ aggregateId }) => {
      handled.push(aggregateId);
      await gate;
      return right(undefined);
    };
    await publish();
    await vi.waitFor(() => expect(handled).toHaveLength(1));
    const claim = vi.spyOn(moduleRef.get(EventDeliveryQueue), "claim");

    for (let count = 1; count < BURST; count += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: one commit after the other.
      await publish();
    }
    openGate();

    await vi.waitFor(async () => expect(await pendingCount()).toBe(0), {
      timeout: 10_000,
    });
    // Time for rounds piled up by the notifications, if there were any.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(new Set(handled).size).toBe(BURST);
    expect(handled).toHaveLength(BURST);
    expect(claim.mock.calls.length).toBeLessThanOrEqual(
      BURST - 1 + MAX_EXTRA_ROUNDS
    );
  }, 30_000);
});
