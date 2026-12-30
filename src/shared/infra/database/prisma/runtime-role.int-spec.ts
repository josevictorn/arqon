import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { EnvModule } from "@/shared/infra/config/env.module";
import {
  createTestSchema,
  dropTestSchema,
  getTestSchema,
  withOwnerClient,
} from "@/test/support/postgres";
import { PrismaModule } from "./prisma.module";
import { PrismaService } from "./prisma.service";

const TEST_SCHEMA_NAME = /^test_\d+_[0-9a-f]{32}$/u;

interface ProbeRow {
  organization_id: string;
}

/**
 * ADR-0031: the application connects with a role that RLS (ADR-0017) applies to.
 * A superuser or `BYPASSRLS` role would make layer 3 of the tenant isolation void.
 */
describe("PostgreSQL runtime role (int)", () => {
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

  it("is neither SUPERUSER nor BYPASSRLS", async () => {
    const rows = await prisma.client.$queryRaw<
      { rolsuper: boolean; rolbypassrls: boolean }[]
    >`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;

    expect(rows).toEqual([{ rolbypassrls: false, rolsuper: false }]);
  });

  describe("with the ADR-0017 policy on a FORCE ROW LEVEL SECURITY table", () => {
    const orgA = UniqueEntityID.create().toString();
    const orgB = UniqueEntityID.create().toString();

    const selectAsRuntime = (tenantId?: string) =>
      prisma.rootClient.$transaction(async (tx) => {
        if (tenantId !== undefined) {
          await tx.$queryRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
        }
        return tx.$queryRaw<
          ProbeRow[]
        >`SELECT organization_id::text FROM rls_probe ORDER BY organization_id`;
      });

    beforeAll(async () => {
      // Created by the owner, like every migrated table; the runtime role gets
      // DML through ALTER DEFAULT PRIVILEGES (docker/postgres/init-app-role.sh).
      await withOwnerClient(getTestSchema().migrationUrl, async (owner) => {
        await owner.query(`
          CREATE TABLE rls_probe (id uuid PRIMARY KEY, organization_id uuid NOT NULL);
          ALTER TABLE rls_probe ENABLE ROW LEVEL SECURITY;
          ALTER TABLE rls_probe FORCE ROW LEVEL SECURITY;
          CREATE POLICY tenant_isolation ON rls_probe USING (
            current_setting('app.current_tenant_id', true) = 'SYSTEM_BYPASS'
            OR organization_id::text = current_setting('app.current_tenant_id', true)
          );
        `);
        await owner.query(
          "INSERT INTO rls_probe (id, organization_id) VALUES ($1, $2), ($3, $4)",
          [
            UniqueEntityID.create().toString(),
            orgA,
            UniqueEntityID.create().toString(),
            orgB,
          ]
        );
      });
    });

    it("returns no rows without set_config", async () => {
      await expect(selectAsRuntime()).resolves.toEqual([]);
    });

    it("returns only the rows of the tenant set with set_config", async () => {
      await expect(selectAsRuntime(orgA)).resolves.toEqual([
        { organization_id: orgA },
      ]);
    });

    it("returns every row with SYSTEM_BYPASS (internal workers)", async () => {
      const rows = await selectAsRuntime("SYSTEM_BYPASS");
      expect(rows.map((row) => row.organization_id).sort()).toEqual(
        [orgA, orgB].sort()
      );
    });

    it("does not leak the tenant outside the transaction (is_local = true)", async () => {
      await selectAsRuntime(orgA);
      await expect(selectAsRuntime()).resolves.toEqual([]);
    });

    it("is ignored by the owner (superuser), which is why the app never uses it", async () => {
      const rows = await withOwnerClient(
        getTestSchema().migrationUrl,
        async (owner) =>
          (await owner.query<ProbeRow>("SELECT organization_id FROM rls_probe"))
            .rows
      );
      expect(rows).toHaveLength(2);
    });
  });

  describe("event_deliveries (ADR-0039)", () => {
    it("has no RLS: infrastructure table, the tenant travels in the envelope", async () => {
      const rows = await prisma.client.$queryRaw<
        { relforcerowsecurity: boolean; relrowsecurity: boolean }[]
      >`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'event_deliveries'::regclass`;

      expect(rows).toEqual([
        { relforcerowsecurity: false, relrowsecurity: false },
      ]);
    });

    it("lets the runtime role insert (identity sequence), read, update and delete", async () => {
      const eventId = UniqueEntityID.create().toString();
      const id = UniqueEntityID.create().toString();
      await prisma.client.outboxEvent.create({
        data: {
          aggregateId: UniqueEntityID.create().toString(),
          eventName: "testing.probe.created.v1",
          eventVersion: 1,
          id: eventId,
          occurredAt: new Date(),
          payload: {},
        },
      });

      const created = await prisma.client.eventDelivery.create({
        data: { consumer: "testing.probe", eventId, id, orderingKey: "k" },
      });
      expect(created).toMatchObject({
        attempts: 0,
        failedAt: null,
        lastError: null,
        status: "PENDING",
      });
      expect(created.seq).toBeGreaterThan(0n);

      await prisma.client.eventDelivery.update({
        data: { attempts: 1, status: "FAILED" },
        where: { id },
      });
      await expect(
        prisma.client.eventDelivery.findUnique({ where: { id } })
      ).resolves.toMatchObject({ attempts: 1, status: "FAILED" });

      await prisma.client.eventDelivery.delete({ where: { id } });
      await prisma.client.outboxEvent.delete({ where: { id: eventId } });
      await expect(
        prisma.client.eventDelivery.count({ where: { eventId } })
      ).resolves.toBe(0);
    });
  });

  describe("test schema isolation", () => {
    it("runs inside the isolated schema of this test file", async () => {
      const [row] = await prisma.client.$queryRaw<
        { schema: string }[]
      >`SELECT current_schema() AS schema`;

      expect(row?.schema).toBe(getTestSchema().name);
      expect(row?.schema).toMatch(TEST_SCHEMA_NAME);
    });

    it("creates a migrated schema and removes it on teardown", async () => {
      const schema = await createTestSchema();
      const exists = () =>
        withOwnerClient(
          schema.migrationUrl,
          async (owner) =>
            (
              await owner.query(
                "SELECT 1 FROM pg_namespace WHERE nspname = $1",
                [schema.name]
              )
            ).rowCount
        );

      expect(schema.name).not.toBe(getTestSchema().name);
      await expect(exists()).resolves.toBe(1);

      await dropTestSchema(schema.name);

      await expect(exists()).resolves.toBe(0);
    });
  });
});
