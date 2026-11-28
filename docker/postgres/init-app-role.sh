#!/bin/sh
# Creates the runtime role used by the application (ADR-0031).
#
# Runs once, from /docker-entrypoint-initdb.d, when the data volume is empty
# (`pnpm infra:reset` re-runs it). The role:
#   - is NOSUPERUSER NOBYPASSRLS, so PostgreSQL RLS policies apply (ADR-0017);
#   - cannot create databases, roles or schema objects (no DDL: migrations run
#     as the owner, POSTGRES_USER, through DATABASE_MIGRATION_URL);
#   - gets DML on every table the owner creates, in any schema of this
#     database, through ALTER DEFAULT PRIVILEGES (migrations never name it).
set -eu

: "${POSTGRES_APP_USER:?POSTGRES_APP_USER is required}"
: "${POSTGRES_APP_PASSWORD:?POSTGRES_APP_PASSWORD is required}"

psql --variable=ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=owner="$POSTGRES_USER" \
  --set=db="$POSTGRES_DB" \
  --set=app_user="$POSTGRES_APP_USER" \
  --set=app_password="$POSTGRES_APP_PASSWORD" <<'SQL'
CREATE ROLE :"app_user" WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION
  PASSWORD :'app_password';

GRANT CONNECT, TEMPORARY ON DATABASE :"db" TO :"app_user";
GRANT USAGE ON SCHEMA public TO :"app_user";

ALTER DEFAULT PRIVILEGES FOR ROLE :"owner"
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner"
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_user";
SQL
