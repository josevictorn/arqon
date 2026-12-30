import { Test, type TestingModule } from "@nestjs/testing";
import pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { EnvModule } from "@/shared/infra/config/env.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import {
  insertDelivery,
  insertOutboxEvent,
  LAST_ERROR,
  ownerQuery,
} from "@/test/support/outbox-rows";
import { getTestSchema } from "@/test/support/postgres";
import { EventDeliveryRedrive } from "./event-delivery.redrive";
import { OUTBOX_CHANNEL } from "./outbox-channel";

const A = "testing.a";
const B = "testing.b";

const idsWith = async (status: string): Promise<string[]> =>
  (
    await ownerQuery<{ id: string }>(
      "SELECT id FROM event_deliveries WHERE status::text = $1 ORDER BY seq",
      [status]
    )
  ).map(({ id }) => id);

describe("EventDeliveryRedrive (int)", () => {
  let moduleRef: TestingModule;
  let redrive: EventDeliveryRedrive;
  let failedA: string;
  let otherFailedA: string;
  let failedB: string;
  let pendingA: string;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [EnvModule, PrismaModule],
      providers: [EventDeliveryRedrive],
    }).compile();
    redrive = moduleRef.get(EventDeliveryRedrive);
  });

  afterAll(() => moduleRef.close());

  beforeEach(async () => {
    await ownerQuery("TRUNCATE outbox_events, event_deliveries");
    const event = await insertOutboxEvent();
    failedA = await insertDelivery(event, A);
    failedB = await insertDelivery(event, B);
    otherFailedA = await insertDelivery(await insertOutboxEvent(), A);
    pendingA = await insertDelivery(await insertOutboxEvent(), A, "PENDING");
  });

  it("by id: resets only that delivery and keeps its last error", async () => {
    expect(await redrive.redrive({ by: "id", id: failedA })).toBe(1);

    const [row] = await ownerQuery(
      `SELECT status::text AS status, attempts, failed_at AS "failedAt",
              last_error AS "lastError", next_attempt_at <= now() AS due
         FROM event_deliveries WHERE id = $1`,
      [failedA]
    );
    expect(row).toEqual({
      attempts: 0,
      due: true,
      failedAt: null,
      lastError: LAST_ERROR,
      status: "PENDING",
    });
    expect(await idsWith("FAILED")).toEqual([failedB, otherFailedA]);
  });

  it("by id: leaves a delivery that is not FAILED alone", async () => {
    expect(await redrive.redrive({ by: "id", id: pendingA })).toBe(0);

    const [row] = await ownerQuery(
      "SELECT attempts FROM event_deliveries WHERE id = $1",
      [pendingA]
    );
    expect(row).toEqual({ attempts: 2 });
  });

  it("by consumer: only its FAILED deliveries", async () => {
    expect(await redrive.redrive({ by: "consumer", consumer: A })).toBe(2);

    expect(await idsWith("FAILED")).toEqual([failedB]);
  });

  it("all: every FAILED delivery", async () => {
    expect(await redrive.redrive({ by: "all" })).toBe(3);

    expect(await idsWith("FAILED")).toEqual([]);
  });

  it("counts without changing anything", async () => {
    expect(await redrive.countFailed({ by: "all" })).toBe(3);

    expect(await idsWith("FAILED")).toHaveLength(3);
  });

  it("wakes the workers", async () => {
    const { rootClient } = moduleRef.get(PrismaService);
    const url = new URL(getTestSchema().databaseUrl);
    url.searchParams.delete("schema");
    const listener = new pg.Client({ connectionString: url.toString() });
    // `NOTIFY` is database-wide: tell ours from the ones of other test files.
    const senders: number[] = [];
    listener.on("notification", (message) => senders.push(message.processId));
    await listener.connect();
    await listener.query(`LISTEN ${OUTBOX_CHANNEL}`);

    await redrive.redrive({ by: "all" });

    // One query at a time: the pool reuses the connection of the redrive.
    const [own] = await rootClient.$queryRaw<
      { pid: number }[]
    >`SELECT pg_backend_pid() AS pid`;
    await vi.waitFor(() => expect(senders).toContain(own?.pid));
    await listener.end();
  });
});
