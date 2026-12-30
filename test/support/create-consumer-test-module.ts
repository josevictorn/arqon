import type { Provider } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { right } from "@/shared/core/logic/either";
import { EnvModule } from "@/shared/infra/config/env.module";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { MongoReadModule } from "@/shared/infra/database/mongodb/mongo-read.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { UnitOfWorkModule } from "@/shared/infra/database/unit-of-work.module";
import { MessagingModule } from "@/shared/infra/messaging/messaging.module";
import { LoggingModule } from "@/shared/infra/observability/logging/logging.module";
import type {
  widgetCreatedV1,
  widgetRenamedV1,
} from "./event-contracts/widget-events.contract";
import { ownerQuery } from "./outbox-rows";

export interface PublishedWidgetEvent {
  readonly organizationId: string;
  readonly title: string;
  readonly version: number;
  readonly widgetId: string;
}

export interface ConsumerTestModule {
  readonly moduleRef: TestingModule;
  /** What a Command does: one event and its deliveries. Returns the `eventId`. */
  readonly publish: (
    contract: typeof widgetCreatedV1 | typeof widgetRenamedV1,
    event: PublishedWidgetEvent
  ) => Promise<string>;
}

/** The delivery pipeline without HTTP, for int tests of event consumers. */
export const createConsumerTestModule = async (
  providers: Provider[]
): Promise<ConsumerTestModule> => {
  const moduleRef = await Test.createTestingModule({
    imports: [
      EnvModule,
      PrismaModule,
      MongoReadModule,
      RequestContextModule,
      LoggingModule,
      UnitOfWorkModule,
      MessagingModule,
    ],
    providers,
  }).compile();
  await moduleRef.init();
  const uow = moduleRef.get(UnitOfWork);

  const publish: ConsumerTestModule["publish"] = async (
    contract,
    { organizationId, title, version, widgetId }
  ) => {
    await moduleRef.get(AlsRequestContext).runAsSystem(() =>
      uow.execute(() => {
        uow.addIntegrationEvent(contract, {
          aggregateId: widgetId,
          aggregateVersion: version,
          payload: { organizationId, title },
        });
        return Promise.resolve(right(undefined));
      })
    );
    const [row] = await ownerQuery<{ id: string }>(
      `SELECT id FROM outbox_events
        WHERE aggregate_id = $1 AND event_name = $2
        ORDER BY id DESC LIMIT 1`,
      [widgetId, contract.eventName]
    );
    if (!row) {
      throw new Error("The event did not reach the Outbox.");
    }
    return row.id;
  };

  return { moduleRef, publish };
};

/** Removes a delivery from the queue: with `redeliver`, it arrives late. */
export const withdrawDelivery = async (
  eventId: string,
  consumer: string
): Promise<void> => {
  await ownerQuery(
    "DELETE FROM event_deliveries WHERE event_id = $1 AND consumer = $2",
    [eventId, consumer]
  );
};

/** Queues again a delivery that is no longer in the queue. */
export const redeliver = async (
  eventId: string,
  consumer: string,
  orderingKey: string
): Promise<void> => {
  await ownerQuery(
    `INSERT INTO event_deliveries (id, event_id, consumer, ordering_key)
     VALUES ($1, $2, $3, $4)`,
    [UniqueEntityID.create().toString(), eventId, consumer, orderingKey]
  );
};
