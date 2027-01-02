-- T6.02a — Identity accounts of the `iam` module.
--
-- No `organization_id` and no RLS on purpose: an account is global and may
-- belong to several organizations (ADR-0017 covers tenant tables only).
--
-- Privileges: the runtime role (ADR-0031) gets DML on this table through the
-- owner's ALTER DEFAULT PRIVILEGES (docker/postgres/init-app-role.sh).

CREATE TABLE "users" (
    -- UUIDv7 generated in the domain (ADR-0014): no default.
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "password_hash" TEXT,
    "avatar_key" VARCHAR(255),
    "locale" VARCHAR(10) NOT NULL DEFAULT 'pt-BR',
    "email_verified_at" TIMESTAMPTZ(3),
    "mfa_totp_secret_encrypted" TEXT,
    "mfa_totp_enabled_at" TIMESTAMPTZ(3),
    "deletion_requested_at" TIMESTAMPTZ(3),
    "deletion_scheduled_for" TIMESTAMPTZ(3),
    "anonymized_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    -- Optimistic lock (ADR-0030).
    "version" INTEGER NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- Decides concurrent sign-ups with the same e-mail (INV-01). An anonymized
-- account gets another address, which frees the original one. The repository
-- matches this index by name: renaming it breaks `IAM.EMAIL_ALREADY_IN_USE`.
CREATE UNIQUE INDEX "users_email_key" ON "users" ("email");

-- Periodic search for accounts whose grace period is over.
CREATE INDEX "idx_users_deletion_scheduled_for"
    ON "users" ("deletion_scheduled_for");
