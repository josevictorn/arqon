import { existsSync } from "node:fs";
import { defineConfig, env } from "prisma/config";

// Prisma 7 no longer loads `.env`. Same order as the test setup: `.env` first,
// then `.env.example` to fill what is missing (never overwrites the environment).
for (const file of [".env", ".env.example"]) {
  if (existsSync(file)) {
    process.loadEnvFile(file);
  }
}

/**
 * Prisma CLI only (`generate`, `migrate`). Migrations run as the schema owner
 * (`DATABASE_MIGRATION_URL`); the application connects as the runtime role
 * without `SUPERUSER`/`BYPASSRLS` (`DATABASE_URL`, ADR-0031).
 */
export default defineConfig({
  datasource: { url: env("DATABASE_MIGRATION_URL") },
  migrations: { path: "prisma/migrations" },
  schema: "prisma/schema.prisma",
});
