import { Injectable } from "@nestjs/common";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import type { WidgetReadModel } from "../../../../application/read-models/widget.read-model";
import { WidgetReadRepository } from "../../../../application/repositories/widget-read.repository";
import type { WidgetKey } from "../../../../application/repositories/widgets.repository";
import {
  EXAMPLE_WIDGET_VIEW,
  type ExampleWidgetView,
} from "../schemas/example-widget.view";

@Injectable()
export class MongoWidgetReadRepository extends WidgetReadRepository {
  constructor(private readonly mongo: MongoReadService) {
    super();
  }

  async findById({
    organizationId,
    widgetId,
  }: WidgetKey): Promise<WidgetReadModel | null> {
    const document = await this.mongo
      .collection<ExampleWidgetView & { _id: string }>(EXAMPLE_WIDGET_VIEW)
      .findOne({ _id: widgetId, organizationId });
    if (document === null) {
      return null;
    }
    const { _id: id, title } = document;
    return { id, organizationId, title };
  }
}
