import { Body, Controller, Get, Param, Patch, Post } from "@nestjs/common";
import {
  CurrentTenant,
  type CurrentTenantContext,
} from "@/shared/infra/auth/current-tenant.decorator";
import { unwrapOrThrow } from "@/shared/infra/http/errors/unwrap-or-throw";
import { FIXTURES_PREFIX } from "@/test/support/http-fixtures.module";
import type { WidgetReadModel } from "../../../application/read-models/widget.read-model";
import { CreateWidgetCommand } from "../../../application/use-cases/commands/create-widget.command";
import { RenameWidgetCommand } from "../../../application/use-cases/commands/rename-widget.command";
import { GetWidgetQuery } from "../../../application/use-cases/queries/get-widget.query";
import { ExampleWidgetIdDto, WidgetTitleDto } from "../dtos/widget.dto";

export const EXAMPLE_WIDGETS_PATH = `${FIXTURES_PREFIX}/example/widgets`;

/** Needs login and `X-Organization-Id`, as a route of a real module. */
@Controller(EXAMPLE_WIDGETS_PATH)
export class ExampleWidgetsController {
  constructor(
    private readonly createWidget: CreateWidgetCommand,
    private readonly renameWidget: RenameWidgetCommand,
    private readonly getWidget: GetWidgetQuery
  ) {}

  @Post()
  async create(
    @CurrentTenant() { organizationId }: CurrentTenantContext,
    @Body() { title }: WidgetTitleDto
  ): Promise<{ id: string }> {
    return unwrapOrThrow(
      await this.createWidget.execute({
        organizationId,
        title,
      })
    );
  }

  @Patch(":id")
  async rename(
    @CurrentTenant() { organizationId }: CurrentTenantContext,
    @Param() { id }: ExampleWidgetIdDto,
    @Body() { title }: WidgetTitleDto
  ): Promise<{ id: string }> {
    return unwrapOrThrow(
      await this.renameWidget.execute({
        organizationId,
        title,
        widgetId: id,
      })
    );
  }

  @Get(":id")
  async find(
    @CurrentTenant() { organizationId }: CurrentTenantContext,
    @Param() { id }: ExampleWidgetIdDto
  ): Promise<WidgetReadModel> {
    return unwrapOrThrow(
      await this.getWidget.execute({
        organizationId,
        widgetId: id,
      })
    );
  }
}
