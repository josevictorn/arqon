-- T4.09 — Outbox as the record of events + delivery queue (ADR-0039).
--
-- Privileges: the runtime role (ADR-0031) gets DML on `event_deliveries` and
-- USAGE on the sequence behind `seq` through the owner's ALTER DEFAULT
-- PRIVILEGES (docker/postgres/init-app-role.sh).

-- 1. `outbox_events` keeps only the envelope: the relay columns go away.
DROP INDEX "idx_outbox_pending";

ALTER TABLE "outbox_events"
    DROP COLUMN "status",
    DROP COLUMN "attempts",
    DROP COLUMN "last_error",
    DROP COLUMN "next_attempt_at",
    DROP COLUMN "published_at",
    DROP COLUMN "headers";

DROP TYPE "OutboxStatus";

-- Manual: Prisma would DROP + ADD the column and lose the existing rows.
ALTER TABLE "outbox_events" RENAME COLUMN "topic" TO "event_name";

-- Retention cleanup scans by age.
CREATE INDEX "idx_outbox_events_occurred_at" ON "outbox_events" ("occurred_at");

-- 2. `event_deliveries`: one row per (event, consumer), deleted when completed.
--
-- No `organization_id` and no RLS on purpose, as in `outbox_events`: it is an
-- infrastructure table, the worker reads every row and the tenant travels
-- inside the envelope (ADR-0019).
CREATE TYPE "EventDeliveryStatus" AS ENUM ('PENDING', 'FAILED');

CREATE TABLE "event_deliveries" (
    "id" UUID NOT NULL,
    -- Manual: arrival order (ADR-0039), NOT an ID, so ADR-0014 does not apply.
    -- Prisma would emit BIGSERIAL, which accepts explicit values on INSERT.
    "seq" BIGINT GENERATED ALWAYS AS IDENTITY,
    "event_id" UUID NOT NULL,
    "consumer" TEXT NOT NULL,
    "ordering_key" TEXT NOT NULL,
    "status" "EventDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "failed_at" TIMESTAMPTZ(3),

    CONSTRAINT "event_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "event_deliveries_event_id_consumer_key"
    ON "event_deliveries" ("event_id", "consumer");

ALTER TABLE "event_deliveries"
    ADD CONSTRAINT "event_deliveries_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "outbox_events" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Manual partial indexes (not declared in schema.prisma).
-- Claim: due deliveries.
CREATE INDEX "idx_event_deliveries_claim"
    ON "event_deliveries" ("next_attempt_at", "seq")
    WHERE "status" = 'PENDING';

-- Order check: is there an older PENDING delivery of the same key?
CREATE INDEX "idx_event_deliveries_ordering"
    ON "event_deliveries" ("consumer", "ordering_key", "seq")
    WHERE "status" = 'PENDING';

-- Metrics and redrive of failed deliveries.
CREATE INDEX "idx_event_deliveries_failed"
    ON "event_deliveries" ("consumer")
    WHERE "status" = 'FAILED';
