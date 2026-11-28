-- T3.05a — Transactional Outbox (ADR-0007).
--
-- No `organization_id` and no RLS on purpose: the relay reads every row and the
-- tenant travels inside the envelope (`payload`, ADR-0019).
--
-- Privileges: the runtime role (DATABASE_URL, ADR-0031) gets SELECT/INSERT/
-- UPDATE/DELETE on this table through the owner's ALTER DEFAULT PRIVILEGES
-- (docker/postgres/init-app-role.sh), so migrations never hardcode its name.

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "topic" TEXT NOT NULL,
    "event_version" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "headers" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- Manual (Prisma cannot express partial indexes): the relay only scans
-- PENDING rows that are due, oldest first (ADR-0007).
CREATE INDEX "idx_outbox_pending" ON "outbox_events" ("next_attempt_at", "occurred_at")
    WHERE "status" = 'PENDING';
