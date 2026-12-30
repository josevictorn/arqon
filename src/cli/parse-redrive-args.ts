import { parseArgs } from "node:util";
import { z } from "zod";
import { type Either, left, right } from "@/shared/core/logic/either";
import type { RedriveFilter } from "@/shared/infra/messaging/event-delivery.redrive";

export const REDRIVE_USAGE = `Usage: pnpm events:redrive <filter>

Sends FAILED event deliveries back to PENDING and wakes the workers.

Filters (exactly one):
  --id <deliveryId>   one delivery
  --consumer <name>   every FAILED delivery of a consumer, e.g. billing.overview-projector
  --all               every FAILED delivery; only shows the count without --yes

Options:
  --yes               confirms --all
  --help              shows this text

A redriven delivery gets all its attempts again (attempts = 0). Fix the cause
first: otherwise it is FAILED again after EVENT_DELIVERY_MAX_ATTEMPTS. It may
also run after newer events of the same ordering key.
`;

export type RedriveCommand =
  | { readonly action: "count" | "redrive"; readonly filter: RedriveFilter }
  | { readonly action: "help" };

const parseOptions = (args: readonly string[]) =>
  parseArgs({
    args: [...args],
    options: {
      all: { type: "boolean" },
      consumer: { type: "string" },
      help: { type: "boolean" },
      id: { type: "string" },
      yes: { type: "boolean" },
    },
  }).values;

/** `Left` = what is wrong, for the operator. */
export const parseRedriveArgs = (
  args: readonly string[]
): Either<string, RedriveCommand> => {
  let options: ReturnType<typeof parseOptions>;
  try {
    options = parseOptions(args);
  } catch (error) {
    return left(error instanceof Error ? error.message : String(error));
  }
  const { all, consumer, help, id, yes } = options;
  if (help) {
    return right({ action: "help" });
  }
  const filters: RedriveFilter[] = [];
  if (id !== undefined) {
    if (!z.guid().safeParse(id).success) {
      return left("--id must be the UUID of a delivery (event_deliveries.id).");
    }
    filters.push({ by: "id", id });
  }
  if (consumer !== undefined) {
    if (consumer.trim() === "") {
      return left("--consumer must not be empty.");
    }
    filters.push({ by: "consumer", consumer });
  }
  if (all) {
    filters.push({ by: "all" });
  }
  const [filter] = filters;
  if (filter === undefined || filters.length > 1) {
    return left("Use exactly one of --id, --consumer or --all.");
  }
  return right({
    action: filter.by === "all" && !yes ? "count" : "redrive",
    filter,
  });
};
