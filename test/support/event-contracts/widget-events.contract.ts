import { z } from "zod";
import {
  defineIntegrationEventContract,
  type IntegrationEventOf,
} from "@/shared/contracts/events/define-integration-event-contract";

/** Fixture contracts: real ones live in `src/shared/contracts/events/`. */
export const widgetCreatedV1 = defineIntegrationEventContract({
  eventName: "example.widget.created.v1",
  payloadSchema: z.object({ organizationId: z.uuid(), title: z.string() }),
  schemaVersion: 1,
});
export type WidgetCreatedV1 = IntegrationEventOf<typeof widgetCreatedV1>;

export const widgetRenamedV1 = defineIntegrationEventContract({
  eventName: "example.widget.renamed.v1",
  payloadSchema: z.object({ organizationId: z.uuid(), title: z.string() }),
  schemaVersion: 2,
});
export type WidgetRenamedV1 = IntegrationEventOf<typeof widgetRenamedV1>;
