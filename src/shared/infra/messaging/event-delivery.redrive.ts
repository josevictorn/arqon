import { Injectable } from "@nestjs/common";
import { Prisma } from "@/shared/infra/database/prisma/generated/client";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { OUTBOX_CHANNEL } from "./outbox-channel";

/** Which `FAILED` deliveries to redrive. */
export type RedriveFilter =
  | { readonly by: "all" }
  | { readonly by: "consumer"; readonly consumer: string }
  | { readonly by: "id"; readonly id: string };

const matching = (filter: RedriveFilter): Prisma.Sql => {
  switch (filter.by) {
    case "id":
      return Prisma.sql`status = 'FAILED' AND id = ${filter.id}::uuid`;
    case "consumer":
      return Prisma.sql`status = 'FAILED' AND consumer = ${filter.consumer}`;
    default:
      return Prisma.sql`status = 'FAILED'`;
  }
};

/**
 * Gives `FAILED` deliveries all their attempts again (ADR-0039, item 9). A
 * redriven delivery may run after, or together with, newer events of the same
 * ordering key: `FAILED` did not hold them back.
 */
@Injectable()
export class EventDeliveryRedrive {
  constructor(private readonly prisma: PrismaService) {}

  async countFailed(filter: RedriveFilter): Promise<number> {
    const [row] = await this.prisma.rootClient.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
        FROM event_deliveries
       WHERE ${matching(filter)}`;
    return row?.count ?? 0;
  }

  /**
   * Back to `PENDING`, due now, and wakes the workers in the same commit.
   * `last_error` stays until the next failure. Returns how many went back.
   */
  async redrive(filter: RedriveFilter): Promise<number> {
    const [row] = await this.prisma.rootClient.$queryRaw<{ count: number }[]>`
      WITH redriven AS (
        UPDATE event_deliveries
           SET status = 'PENDING',
               attempts = 0,
               next_attempt_at = now(),
               failed_at = NULL
         WHERE ${matching(filter)}
        RETURNING id
      )
      SELECT count(*)::int AS count,
             CASE WHEN count(*) > 0
                  THEN pg_notify(${OUTBOX_CHANNEL}, '')::text
              END AS notified
        FROM redriven`;
    return row?.count ?? 0;
  }
}
