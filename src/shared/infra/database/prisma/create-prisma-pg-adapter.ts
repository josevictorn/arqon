import { PrismaPg } from "@prisma/adapter-pg";

/** Unquoted PostgreSQL identifier: safe inside the `-c search_path=` startup option. */
const SCHEMA_IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/u;

export interface PgConnectionSettings {
  readonly connectionString: string;
  readonly schema: string | undefined;
}

/**
 * Splits Prisma's `?schema=` parameter out of `DATABASE_URL`: `pg` does not
 * understand it, and the schema must reach both the Prisma queries (adapter
 * option) and raw SQL (`search_path`, so `current_schema()` agrees).
 */
export const parsePgConnectionSettings = (
  databaseUrl: string
): PgConnectionSettings => {
  const url = new URL(databaseUrl);
  const schema = url.searchParams.get("schema") ?? undefined;
  url.searchParams.delete("schema");

  if (schema !== undefined && !SCHEMA_IDENTIFIER.test(schema)) {
    throw new Error(
      `Invalid "schema" parameter in DATABASE_URL: "${schema}" must match ${SCHEMA_IDENTIFIER.source}.`
    );
  }
  return { connectionString: url.toString(), schema };
};

/** `pg` driver adapter for Prisma 7, honoring the `?schema=` of `DATABASE_URL`. */
export const createPrismaPgAdapter = (databaseUrl: string): PrismaPg => {
  const { connectionString, schema } = parsePgConnectionSettings(databaseUrl);
  if (schema === undefined) {
    return new PrismaPg({ connectionString });
  }
  return new PrismaPg(
    { connectionString, options: `-c search_path=${schema}` },
    { schema }
  );
};
