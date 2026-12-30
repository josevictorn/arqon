import { Injectable } from "@nestjs/common";
import { IntegrationEventConsumer } from "@/shared/application/messaging/integration-event-consumer.decorator";
import { NonRetryableEventError } from "@/shared/application/messaging/non-retryable-event.error";
import {
  type DeliveryInfo,
  OnIntegrationEvent,
} from "@/shared/application/messaging/on-integration-event.decorator";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { type Either, left, right } from "@/shared/core/logic/either";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { AppendProjector } from "@/shared/infra/messaging/projection/append-projector";
import { StateProjector } from "@/shared/infra/messaging/projection/state-projector";
import {
  type WidgetCreatedV1,
  type WidgetRenamedV1,
  widgetCreatedV1,
  widgetRenamedV1,
} from "./event-contracts/widget-events.contract";
import { ownerQuery } from "./outbox-rows";

/**
 * One consumer of each kind (T4.13a): a view of state, a log and a subscriber
 * without a base class. The test creates their tables in its own schema.
 */
export const createProjectionTables = async (): Promise<void> => {
  await ownerQuery(
    "CREATE TABLE example_widgets (id uuid PRIMARY KEY, organization_id uuid NOT NULL, title text NOT NULL)"
  );
  await ownerQuery(
    "CREATE TABLE example_widget_activities (widget_id uuid NOT NULL, title text NOT NULL)"
  );
};

export const WIDGET_VIEW = "example_widget_views";
export const WIDGET_VIEW_CONSUMER = "example.widget-view-projector";

export interface WidgetView {
  readonly organizationId: string;
  readonly title: string;
}

@Injectable()
@IntegrationEventConsumer({ name: WIDGET_VIEW_CONSUMER })
export class WidgetViewProjector extends StateProjector<WidgetView> {
  protected readonly view = WIDGET_VIEW;

  private readonly prisma: PrismaService;

  constructor(mongo: MongoReadService, prisma: PrismaService) {
    super(mongo);
    this.prisma = prisma;
  }

  // Default ordering key: `aggregateId`, the id of the widget.
  @OnIntegrationEvent(widgetCreatedV1)
  onCreated(_event: WidgetCreatedV1, delivery: DeliveryInfo) {
    return this.refresh(delivery);
  }

  @OnIntegrationEvent(widgetRenamedV1)
  onRenamed(_event: WidgetRenamedV1, delivery: DeliveryInfo) {
    return this.refresh(delivery);
  }

  protected async loadState(widgetId: string): Promise<WidgetView | null> {
    const [widget] = await this.prisma.client.$queryRaw<WidgetView[]>`
      SELECT organization_id::text AS "organizationId", title
        FROM example_widgets WHERE id = ${widgetId}::uuid`;
    return widget ?? null;
  }
}

export const WIDGET_LOG = "example_widget_logs";
export const WIDGET_LOG_CONSUMER = "example.widget-log-projector";

export interface WidgetLogEntry {
  readonly title: string;
  readonly widgetId: string;
}

@Injectable()
@IntegrationEventConsumer({ name: WIDGET_LOG_CONSUMER })
export class WidgetLogProjector extends AppendProjector<WidgetLogEntry> {
  // No constructor: Nest injects the one of the base class.
  protected readonly view = WIDGET_LOG;

  @OnIntegrationEvent(widgetCreatedV1)
  onCreated(event: WidgetCreatedV1) {
    return this.append(event, {
      title: event.payload.title,
      widgetId: event.aggregateId,
    });
  }
}

/** Stands for the repository contract of a module (`application/repositories/`). */
export abstract class WidgetActivityRepository {
  abstract add(widgetId: string, title: string): Promise<void>;
}

@Injectable()
export class PrismaWidgetActivityRepository extends WidgetActivityRepository {
  private readonly prisma: PrismaService;

  constructor(prisma: PrismaService) {
    super();
    this.prisma = prisma;
  }

  async add(widgetId: string, title: string): Promise<void> {
    await this.prisma.client.$executeRaw`
      INSERT INTO example_widget_activities (widget_id, title)
      VALUES (${widgetId}::uuid, ${title})`;
  }
}

/**
 * The subscriber pattern (ADR-0039, item 6): no base class, contracts only (no
 * `infra/`), effects through the `UnitOfWork`, which joins the transaction of
 * the delivery. No `processed_events`: the delivery is deleted in the commit
 * of the effect.
 */
@Injectable()
@IntegrationEventConsumer({ name: "example.widget-activity-subscriber" })
export class WidgetActivitySubscriber {
  /** Set by the test: how the next attempts fail, after the write. */
  readonly failures: ("non-retryable" | "retryable")[] = [];

  private readonly activities: WidgetActivityRepository;
  private readonly uow: UnitOfWork;

  constructor(uow: UnitOfWork, activities: WidgetActivityRepository) {
    this.uow = uow;
    this.activities = activities;
  }

  @OnIntegrationEvent(widgetCreatedV1)
  handle(event: WidgetCreatedV1): Promise<Either<unknown, void>> {
    return this.uow.execute<unknown, void>(async () => {
      await this.activities.add(event.aggregateId, event.payload.title);
      const failure = this.failures.shift();
      if (failure === "non-retryable") {
        // No retry can fix it: straight to FAILED.
        throw new NonRetryableEventError("The widget can never be recorded");
      }
      // Left: rollback, then retried with backoff.
      return failure === "retryable"
        ? left(new Error("Not ready yet"))
        : right(undefined);
    });
  }
}
