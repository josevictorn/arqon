import { Body, Controller, Get, Param, Patch, Post } from "@nestjs/common";
import { RequestContextPort } from "@/shared/application/context/request-context.port";
import { NotAllowedError } from "@/shared/core/errors/common-errors";
import { left } from "@/shared/core/logic/either";
import { Public } from "@/shared/infra/auth/public.decorator";
import { unwrapOrThrow } from "@/shared/infra/http/errors/unwrap-or-throw";
import { FIXTURES_PREFIX } from "@/test/support/http-fixtures.module";
import type { WidgetReadModel } from "../../../application/read-models/widget.read-model";
import { CreateWidgetCommand } from "../../../application/use-cases/commands/create-widget.command";
import { RenameWidgetCommand } from "../../../application/use-cases/commands/rename-widget.command";
import { GetWidgetQuery } from "../../../application/use-cases/queries/get-widget.query";
import { ExampleWidgetIdDto, WidgetTitleDto } from "../dtos/widget.dto";

export const EXAMPLE_WIDGETS_PATH = `${FIXTURES_PREFIX}/example/widgets`;

/** Public: its e2e are about the event pipeline, not about login. */
@Public()
@Controller(EXAMPLE_WIDGETS_PATH)
export class ExampleWidgetsController {
  constructor(
    private readonly requestContext: RequestContextPort,
    private readonly createWidget: CreateWidgetCommand,
    private readonly renameWidget: RenameWidgetCommand,
    private readonly getWidget: GetWidgetQuery
  ) {}

  @Post()
  async create(@Body() { title }: WidgetTitleDto): Promise<{ id: string }> {
    return unwrapOrThrow(
      await this.createWidget.execute({
        organizationId: this.organizationId(),
        title,
      })
    );
  }

  @Patch(":id")
  async rename(
    @Param() { id }: ExampleWidgetIdDto,
    @Body() { title }: WidgetTitleDto
  ): Promise<{ id: string }> {
    return unwrapOrThrow(
      await this.renameWidget.execute({
        organizationId: this.organizationId(),
        title,
        widgetId: id,
      })
    );
  }

  @Get(":id")
  async find(@Param() { id }: ExampleWidgetIdDto): Promise<WidgetReadModel> {
    return unwrapOrThrow(
      await this.getWidget.execute({
        organizationId: this.organizationId(),
        widgetId: id,
      })
    );
  }

  /** Set by `setTenantFromTestHeader`, which plays the guard of T5.06. */
  private organizationId(): string {
    const { tenantId } = this.requestContext;
    return tenantId ?? unwrapOrThrow(left(new NotAllowedError()));
  }
}
