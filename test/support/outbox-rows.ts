import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { getTestSchema, withOwnerClient } from "./postgres";

/** Raw rows of the Outbox and its queue, for tests of the queue itself. */
export const ownerQuery = <T extends object>(
  sql: string,
  values: unknown[] = []
): Promise<T[]> =>
  withOwnerClient(getTestSchema().migrationUrl, async (owner) => {
    const { rows } = await owner.query<T>(sql, values);
    return rows;
  });

/** An event of `ageDays` ago, without deliveries. Returns its id. */
export const insertOutboxEvent = async (ageDays = 0): Promise<string> => {
  const id = UniqueEntityID.create().toString();
  await ownerQuery(
    `INSERT INTO outbox_events
       (id, aggregate_id, event_name, event_version, payload, occurred_at)
     VALUES ($1, $1, 'testing.probe.created.v1', 1, '{}',
             now() - make_interval(days => $2))`,
    [id, ageDays]
  );
  return id;
};

export const LAST_ERROR = "Error [boom]";

/** A delivery of `eventId`; `FAILED` = out of attempts. Returns its id. */
export const insertDelivery = async (
  eventId: string,
  consumer: string,
  status: "FAILED" | "PENDING" = "FAILED"
): Promise<string> => {
  const id = UniqueEntityID.create().toString();
  const failed = status === "FAILED";
  await ownerQuery(
    `INSERT INTO event_deliveries
       (id, event_id, consumer, ordering_key, status, attempts, last_error,
        failed_at, next_attempt_at)
     VALUES ($1, $2::uuid, $3, ($2::uuid)::text, $4::"EventDeliveryStatus", $5, $6,
             CASE WHEN $7 THEN now() END, now() + interval '1 hour')`,
    [id, eventId, consumer, status, failed ? 10 : 2, LAST_ERROR, failed]
  );
  return id;
};
