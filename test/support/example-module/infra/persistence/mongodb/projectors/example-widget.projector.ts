import { Injectable } from "@nestjs/common";
import { IntegrationEventConsumer } from "@/shared/application/messaging/integration-event-consumer.decorator";
import {
  type DeliveryInfo,
  OnIntegrationEvent,
} from "@/shared/application/messaging/on-integration-event.decorator";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { StateProjector } from "@/shared/infra/messaging/projection/state-projector";
import {
  type WidgetCreatedV1,
  type WidgetRenamedV1,
  widgetCreatedV1,
  widgetRenamedV1,
} from "@/test/support/event-contracts/widget-events.contract";
import {
  EXAMPLE_WIDGET_VIEW,
  type ExampleWidgetView,
} from "../schemas/example-widget.view";

export const WIDGET_VIEW_CONSUMER = "example.widget-projector";

@Injectable()
@IntegrationEventConsumer({ name: WIDGET_VIEW_CONSUMER })
export class ExampleWidgetProjector extends StateProjector<ExampleWidgetView> {
  protected readonly view = EXAMPLE_WIDGET_VIEW;

  constructor(
    mongo: MongoReadService,
    private readonly prisma: PrismaService
  ) {
    super(mongo);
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

  protected async loadState(
    widgetId: string
  ): Promise<ExampleWidgetView | null> {
    const [widget] = await this.prisma.client.$queryRaw<ExampleWidgetView[]>`
      SELECT organization_id::text AS "organizationId", title
        FROM example_widgets WHERE id = ${widgetId}::uuid`;
    return widget ?? null;
  }
}
