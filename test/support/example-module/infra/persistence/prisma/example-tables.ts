import { ownerQuery } from "@/test/support/outbox-rows";

/**
 * Write tables of the module, created by the test in its own schema: no
 * migration in `prisma/`. Same RLS as a real tenant table (ADR-0017).
 *
 * `example_widget_activities` has no unique key on `event_id` on purpose: a
 * second effect of the same event must show up as a second row.
 */
export const createExampleTables = async (): Promise<void> => {
  await ownerQuery(`
    CREATE TABLE example_widgets (
      id uuid PRIMARY KEY,
      organization_id uuid NOT NULL,
      title text NOT NULL,
      version int NOT NULL
    );
    CREATE TABLE example_widget_activities (
      seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      event_id uuid NOT NULL,
      organization_id uuid NOT NULL,
      widget_id uuid NOT NULL,
      title text NOT NULL
    );
    ${["example_widgets", "example_widget_activities"]
      .map(
        (table) => `
    ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON ${table}
      USING (current_setting('app.current_tenant_id', true) = 'SYSTEM_BYPASS'
        OR organization_id::text = current_setting('app.current_tenant_id', true));`
      )
      .join("\n")}
  `);
};
