import { Injectable } from "@nestjs/common";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { OptimisticLockException } from "@/shared/infra/database/optimistic-lock.exception";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import {
  type WidgetKey,
  WidgetsRepository,
} from "../../../../application/repositories/widgets.repository";
import { Widget } from "../../../../domain/entities/widget";

interface WidgetRow {
  readonly title: string;
  readonly version: number;
}

/** Raw SQL only because the table is not in `schema.prisma`. */
@Injectable()
export class PrismaWidgetsRepository extends WidgetsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async findById({
    organizationId,
    widgetId,
  }: WidgetKey): Promise<Widget | null> {
    const [row] = await this.prisma.client.$queryRaw<WidgetRow[]>`
      SELECT title, version FROM example_widgets
       WHERE id = ${widgetId}::uuid
         AND organization_id = ${organizationId}::uuid`;
    return row === undefined
      ? null
      : Widget.restore(
          { organizationId, title: row.title },
          UniqueEntityID.restore(widgetId),
          row.version
        );
  }

  async save(widget: Widget): Promise<void> {
    const { organizationId, title, version } = widget;
    const id = widget.id.toString();
    if (version === 0) {
      await this.prisma.client.$executeRaw`
        INSERT INTO example_widgets (id, organization_id, title, version)
        VALUES (${id}::uuid, ${organizationId}::uuid, ${title}, 1)`;
      return;
    }
    const updated = await this.prisma.client.$executeRaw`
      UPDATE example_widgets
         SET title = ${title}, version = version + 1
       WHERE id = ${id}::uuid
         AND organization_id = ${organizationId}::uuid
         AND version = ${version}`;
    if (updated === 0) {
      throw new OptimisticLockException("Widget", id, version);
    }
  }
}
