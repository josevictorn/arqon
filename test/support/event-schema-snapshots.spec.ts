import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineIntegrationEventContract } from "@/shared/contracts/events/define-integration-event-contract";
import {
  widgetCreatedV1,
  widgetRenamedV1,
} from "./event-contracts/widget-events.contract";
import {
  checkEventSchemas,
  findEventContracts,
} from "./event-schema-snapshots";

const changedWidgetCreated = (schemaVersion: number) =>
  defineIntegrationEventContract({
    eventName: "example.widget.created.v1",
    payloadSchema: widgetCreatedV1.payloadSchema.extend({
      color: z.string().optional(),
    }),
    schemaVersion,
  });

describe("event schema snapshots (ADR-0039, item 8)", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "event-schemas-"));
  });

  afterEach(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  it("finds every contract exported under a directory", async () => {
    const contracts = await findEventContracts(
      resolve(process.cwd(), "test/support/event-contracts")
    );

    expect(contracts).toHaveLength(2);
    expect(contracts).toEqual(
      expect.arrayContaining([widgetCreatedV1, widgetRenamedV1])
    );
  });

  it("keeps the fixture contracts equal to their versioned files", async () => {
    const contractsDirectory = resolve(
      process.cwd(),
      "test/support/event-contracts"
    );

    expect(
      checkEventSchemas(await findEventContracts(contractsDirectory), {
        directory: join(contractsDirectory, "__schemas__"),
        update: process.env.UPDATE_EVENT_SCHEMAS === "1",
      })
    ).toEqual([]);
  });

  it("fails for a contract without a file, and passes after the update", () => {
    const contracts = [widgetCreatedV1, widgetRenamedV1];
    const problems = checkEventSchemas(contracts, { directory, update: false });

    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("example.widget.created.v1@1");
    expect(problems[0]).toContain("UPDATE_EVENT_SCHEMAS=1 pnpm test:unit");
    expect(readdirSync(directory)).toEqual([]);

    expect(checkEventSchemas(contracts, { directory, update: true })).toEqual(
      []
    );
    expect(readdirSync(directory).sort()).toEqual([
      "example.widget.created.v1@1.json",
      "example.widget.renamed.v1@2.json",
    ]);
    expect(checkEventSchemas(contracts, { directory, update: false })).toEqual(
      []
    );
  });

  it("fails for a changed contract, and passes after the update", () => {
    checkEventSchemas([widgetCreatedV1], { directory, update: true });
    const changed = [changedWidgetCreated(1)];

    const problems = checkEventSchemas(changed, { directory, update: false });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Raise schemaVersion");
    expect(problems[0]).toContain(".vN+1");

    checkEventSchemas(changed, { directory, update: true });
    expect(checkEventSchemas(changed, { directory, update: false })).toEqual(
      []
    );
  });

  it("keeps the file of the previous revision when schemaVersion goes up", () => {
    checkEventSchemas([widgetCreatedV1], { directory, update: true });
    checkEventSchemas([changedWidgetCreated(2)], { directory, update: true });

    expect(
      checkEventSchemas([widgetCreatedV1], { directory, update: false })
    ).toEqual([]);
    expect(readdirSync(directory)).toHaveLength(2);
  });
});
