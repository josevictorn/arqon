import { Injectable } from "@nestjs/common";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import {
  WidgetActivitiesRepository,
  type WidgetActivity,
} from "../../../../application/repositories/widget-activities.repository";

@Injectable()
export class PrismaWidgetActivitiesRepository extends WidgetActivitiesRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async add({
    eventId,
    organizationId,
    title,
    widgetId,
  }: WidgetActivity): Promise<void> {
    await this.prisma.client.$executeRaw`
      INSERT INTO example_widget_activities
        (event_id, organization_id, widget_id, title)
      VALUES (${eventId}::uuid, ${organizationId}::uuid, ${widgetId}::uuid,
              ${title})`;
  }
}
