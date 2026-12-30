import { Injectable } from "@nestjs/common";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import type { ConcurrencyError } from "@/shared/core/errors/common-errors";
import { type Either, right } from "@/shared/core/logic/either";
import { widgetCreatedV1 } from "@/test/support/event-contracts/widget-events.contract";
import { Widget } from "../../../domain/entities/widget";
import { WidgetsRepository } from "../../repositories/widgets.repository";

export interface CreateWidgetInput {
  readonly organizationId: string;
  readonly title: string;
}

@Injectable()
export class CreateWidgetCommand {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly widgets: WidgetsRepository
  ) {}

  execute({
    organizationId,
    title,
  }: CreateWidgetInput): Promise<Either<ConcurrencyError, { id: string }>> {
    return this.uow.execute<never, { id: string }>(async () => {
      const widget = Widget.create({ organizationId, title });
      await this.widgets.save(widget);
      this.uow.track(widget);
      const id = widget.id.toString();
      this.uow.addIntegrationEvent(widgetCreatedV1, {
        aggregateId: id,
        aggregateVersion: widget.version + 1,
        payload: { organizationId, title },
      });
      return right({ id });
    });
  }
}
