import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EnvModule } from "@/shared/infra/config/env.module";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { LoggingModule } from "@/shared/infra/observability/logging/logging.module";
import {
  insertDelivery,
  insertOutboxEvent,
  ownerQuery,
} from "@/test/support/outbox-rows";
import {
  OUTBOX_CLEANUP_BATCH_SIZE,
  OutboxCleanupJob,
} from "./outbox-cleanup.job";

const eventIds = async (): Promise<string[]> =>
  (await ownerQuery<{ id: string }>("SELECT id FROM outbox_events")).map(
    ({ id }) => id
  );

const insertExpired = (count: number) =>
  ownerQuery(
    `INSERT INTO outbox_events
       (id, aggregate_id, event_name, event_version, payload, occurred_at)
     SELECT gen_random_uuid(), gen_random_uuid(), 'testing.probe.created.v1',
            1, '{}', now() - interval '8 days'
       FROM generate_series(1, $1::int)`,
    [count]
  );

describe("OutboxCleanupJob (int)", () => {
  // Two processes: each module has its own Prisma client and pool.
  let modules: TestingModule[];
  let job: OutboxCleanupJob;
  let otherJob: OutboxCleanupJob;

  beforeAll(async () => {
    // Without `init()` the loop never starts: each test calls `clean()`.
    modules = await Promise.all(
      [1, 2].map(() =>
        Test.createTestingModule({
          imports: [
            EnvModule,
            RequestContextModule,
            LoggingModule,
            PrismaModule,
          ],
          providers: [OutboxCleanupJob],
        }).compile()
      )
    );
    [job, otherJob] = modules.map((moduleRef) =>
      moduleRef.get(OutboxCleanupJob)
    ) as [OutboxCleanupJob, OutboxCleanupJob];
  });

  afterAll(() => Promise.all(modules.map((moduleRef) => moduleRef.close())));

  beforeEach(async () => {
    await ownerQuery("TRUNCATE outbox_events, event_deliveries");
  });

  it("deletes only the expired events without deliveries", async () => {
    await insertOutboxEvent(8);
    const failed = await insertOutboxEvent(8);
    await insertDelivery(failed, "testing.a", "FAILED");
    const pending = await insertOutboxEvent(8);
    await insertDelivery(pending, "testing.a", "PENDING");
    const recent = await insertOutboxEvent(1);

    expect(await job.clean()).toBe(1);

    expect((await eventIds()).sort()).toEqual([failed, pending, recent].sort());
  });

  it("deletes more than one batch in one run", async () => {
    const count = 2 * OUTBOX_CLEANUP_BATCH_SIZE + 1;
    await insertExpired(count);

    expect(await job.clean()).toBe(count);

    expect(await eventIds()).toEqual([]);
  });

  it("two jobs at once delete each row once, without errors", async () => {
    const count = 4 * OUTBOX_CLEANUP_BATCH_SIZE;
    await insertExpired(count);

    const [mine, other] = await Promise.all([job.clean(), otherJob.clean()]);

    // A job may stop at rows the other holds, but nobody counts one twice.
    expect(mine + other + (await eventIds()).length).toBe(count);
    await job.clean();
    expect(await eventIds()).toEqual([]);
  });
});
