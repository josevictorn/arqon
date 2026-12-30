import { Injectable } from "@nestjs/common";
import { ResourceNotFoundError } from "@/shared/core/errors/common-errors";
import { type Either, left, right } from "@/shared/core/logic/either";
import type { WidgetReadModel } from "../../read-models/widget.read-model";
import { WidgetReadRepository } from "../../repositories/widget-read.repository";
import type { WidgetKey } from "../../repositories/widgets.repository";

/** Reads only MongoDB: a widget not projected yet is a `404`. */
@Injectable()
export class GetWidgetQuery {
  constructor(private readonly widgets: WidgetReadRepository) {}

  async execute(
    key: WidgetKey
  ): Promise<Either<ResourceNotFoundError, WidgetReadModel>> {
    const widget = await this.widgets.findById(key);
    return widget === null
      ? left(new ResourceNotFoundError("Widget", key.widgetId))
      : right(widget);
  }
}
