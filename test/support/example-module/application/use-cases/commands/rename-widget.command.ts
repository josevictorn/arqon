import { Injectable } from "@nestjs/common";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import {
  type ConcurrencyError,
  ResourceNotFoundError,
} from "@/shared/core/errors/common-errors";
import { type Either, left, right } from "@/shared/core/logic/either";
import { widgetRenamedV1 } from "@/test/support/event-contracts/widget-events.contract";
import {
  type WidgetKey,
  WidgetsRepository,
} from "../../repositories/widgets.repository";

export interface RenameWidgetInput extends WidgetKey {
  readonly title: string;
}

@Injectable()
export class RenameWidgetCommand {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly widgets: WidgetsRepository
  ) {}

  execute({
    organizationId,
    title,
    widgetId,
  }: RenameWidgetInput): Promise<
    Either<ConcurrencyError | ResourceNotFoundError, { id: string }>
  > {
    return this.uow.execute<ResourceNotFoundError, { id: string }>(async () => {
      const widget = await this.widgets.findById({ organizationId, widgetId });
      if (widget === null) {
        return left(new ResourceNotFoundError("Widget", widgetId));
      }
      widget.rename(title);
      await this.widgets.save(widget);
      this.uow.track(widget);
      this.uow.addIntegrationEvent(widgetRenamedV1, {
        aggregateId: widgetId,
        aggregateVersion: widget.version + 1,
        payload: { organizationId, title },
      });
      return right({ id: widgetId });
    });
  }
}
