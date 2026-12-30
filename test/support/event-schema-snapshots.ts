import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

/** What identifies and describes a contract in the snapshot files. */
export interface SnapshotContract {
  readonly envelopeSchema: z.ZodType;
  readonly eventName: string;
  readonly schemaVersion: number;
}

export interface CheckEventSchemasOptions {
  /** Where the `<eventName>@<schemaVersion>.json` files are. */
  readonly directory: string;
  /** `UPDATE_EVENT_SCHEMAS=1`: writes the missing and different files. */
  readonly update: boolean;
}

const UPDATE_COMMAND = "UPDATE_EVENT_SCHEMAS=1 pnpm test:unit";

const isContract = (value: unknown): value is SnapshotContract =>
  typeof value === "object" &&
  value !== null &&
  "eventName" in value &&
  typeof value.eventName === "string" &&
  "schemaVersion" in value &&
  typeof value.schemaVersion === "number" &&
  "envelopeSchema" in value &&
  value.envelopeSchema instanceof z.ZodType;

/**
 * Every contract exported under `directory`, recognized by its shape, so there
 * is no list to edit. Not `import.meta.glob`: `tsc` rejects `import.meta` with
 * `module: commonjs`.
 */
export const findEventContracts = async (
  directory: string
): Promise<SnapshotContract[]> => {
  const files = readdirSync(directory, { encoding: "utf8", recursive: true })
    .filter((file) => file.endsWith(".ts") && !file.endsWith("spec.ts"))
    .sort();
  const modules = await Promise.all(
    files.map((file) => import(join(directory, file)) as Promise<object>)
  );
  const exported = modules.flatMap((module): unknown[] =>
    Object.values(module)
  );
  return [...new Set(exported)].filter(isContract);
};

/**
 * Compares the JSON Schema of each contract with its versioned file (ADR-0039,
 * item 8; ADR-0023). Returns one message per problem; empty = all match.
 */
export const checkEventSchemas = (
  contracts: readonly SnapshotContract[],
  { directory, update }: CheckEventSchemasOptions
): string[] => {
  const problems: string[] = [];
  for (const { envelopeSchema, eventName, schemaVersion } of contracts) {
    const id = `${eventName}@${schemaVersion}`;
    const path = join(directory, `${id}.json`);
    const json = `${JSON.stringify(z.toJSONSchema(envelopeSchema), null, 2)}\n`;
    const exists = existsSync(path);
    // Compared as data: the formatting of the file does not matter.
    if (
      exists &&
      isDeepStrictEqual(
        JSON.parse(readFileSync(path, "utf8")),
        JSON.parse(json)
      )
    ) {
      continue;
    }
    if (update) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(path, json);
      continue;
    }
    problems.push(
      exists
        ? `${id}: the JSON Schema changed. Raise schemaVersion (compatible change) or create a new .vN+1 event (breaking change), then run "${UPDATE_COMMAND}" (ADR-0023).`
        : `${id}: no JSON Schema file. Run "${UPDATE_COMMAND}" and commit ${relative(process.cwd(), path)}.`
    );
  }
  return problems;
};
