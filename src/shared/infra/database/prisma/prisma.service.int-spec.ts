import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { EnvModule } from "@/shared/infra/config/env.module";
import { buildIntegrationEventEnvelope } from "@/test/factories/integration-event-envelope.factory";
import { getTestSchema } from "@/test/support/postgres";
import type { Prisma } from "./generated/client";
import { PrismaModule } from "./prisma.module";
import { PrismaService } from "./prisma.service";

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const TRACEPARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

describe("PrismaService (int)", () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;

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

  it("runs inside the isolated schema of this test file", async () => {
    const [row] = await prisma.client.$queryRaw<
      { schema: string }[]
    >`SELECT current_schema() AS schema`;

    expect(row?.schema).toBe(getTestSchema().name);
  });

  it("writes and reads an OutboxEvent whose id is a UUIDv7 from UniqueEntityID", async () => {
    const eventId = UniqueEntityID.create().toString();
    const envelope = buildIntegrationEventEnvelope(
      { invoiceId: UniqueEntityID.create().toString() },
      { eventId }
    );
    const occurredAt = new Date(envelope.occurredAt);
    // The envelope is plain JSON by contract (ADR-0019); the T3.05c Outbox
    // writer owns the real serialization.
    const payload: Prisma.InputJsonObject = JSON.parse(
      JSON.stringify(envelope)
    );

    await prisma.client.outboxEvent.create({
      data: {
        aggregateId: envelope.aggregateId,
        eventVersion: envelope.schemaVersion,
        headers: { eventId, eventVersion: "1", traceparent: TRACEPARENT },
        id: eventId,
        occurredAt,
        payload,
        topic: envelope.eventName,
      },
    });

    const stored = await prisma.client.outboxEvent.findUniqueOrThrow({
      where: { id: eventId },
    });

    expect(stored.id).toMatch(UUID_V7);
    expect(stored).toMatchObject({
      aggregateId: envelope.aggregateId,
      attempts: 0,
      lastError: null,
      occurredAt,
      payload: envelope,
      publishedAt: null,
      status: "PENDING",
      topic: "billing.invoice.paid.v1",
    });
    expect(stored.nextAttemptAt).toBeInstanceOf(Date);
  });
});
