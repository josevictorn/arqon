import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkEventSchemas,
  findEventContracts,
} from "@/test/support/event-schema-snapshots";

const CONTRACTS_DIRECTORY = resolve(
  process.cwd(),
  "src/shared/contracts/events"
);

describe("Integration Event contracts", () => {
  it("match their versioned JSON Schema in __schemas__/", async () => {
    const contracts = await findEventContracts(CONTRACTS_DIRECTORY);

    expect(
      checkEventSchemas(contracts, {
        directory: resolve(CONTRACTS_DIRECTORY, "__schemas__"),
        update: process.env.UPDATE_EVENT_SCHEMAS === "1",
      })
    ).toEqual([]);
  });
});
