import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { EnvModule } from "@/shared/infra/config/env.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";

const IDENTITY_ALWAYS_ERROR = /non-DEFAULT value into column "seq"/u;

/** Guarantees of the `event_deliveries` table itself (ADR-0039, item 2). */
describe("event_deliveries schema (int)", () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;

  const newId = () => UniqueEntityID.create().toString();

  const insertEvent = async () => {
    const id = newId();
    await prisma.client.outboxEvent.create({
      data: {
        aggregateId: newId(),
        eventName: "testing.probe.created.v1",
        eventVersion: 1,
        id,
        occurredAt: new Date(),
        payload: {},
      },
    });
    return id;
  };

  const insertDelivery = (eventId: string, consumer: string) =>
    prisma.client.eventDelivery.create({
      data: { consumer, eventId, id: newId(), orderingKey: "key" },
    });

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [EnvModule, PrismaModule],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it("refuses to delete an event that still has a delivery (RESTRICT)", async () => {
    const eventId = await insertEvent();
    const delivery = await insertDelivery(eventId, "testing.a");
    const deleteEvent = () =>
      prisma.client.outboxEvent.delete({ where: { id: eventId } });

    await expect(deleteEvent()).rejects.toMatchObject({ code: "P2003" });

    await prisma.client.eventDelivery.delete({ where: { id: delivery.id } });
    await expect(deleteEvent()).resolves.toMatchObject({ id: eventId });
  });

  it("allows one delivery per (event, consumer)", async () => {
    const eventId = await insertEvent();
    await insertDelivery(eventId, "testing.a");

    await expect(insertDelivery(eventId, "testing.a")).rejects.toMatchObject({
      code: "P2002",
    });
    await expect(insertDelivery(eventId, "testing.b")).resolves.toBeDefined();
  });

  it("assigns seq in arrival order and never accepts it from the caller", async () => {
    const eventId = await insertEvent();
    const first = await insertDelivery(eventId, "testing.a");
    const second = await insertDelivery(eventId, "testing.b");
    expect(second.seq).toBeGreaterThan(first.seq);

    await expect(
      prisma.client.$executeRaw`
        INSERT INTO event_deliveries (id, seq, event_id, consumer, ordering_key)
        VALUES (${newId()}::uuid, 1, ${eventId}::uuid, 'testing.c', 'key')`
    ).rejects.toThrow(IDENTITY_ALWAYS_ERROR);
  });
});
