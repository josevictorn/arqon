import { Module } from "@nestjs/common";
import { MongoReadModule } from "@/shared/infra/database/mongodb/mongo-read.module";
import { WidgetActivitiesRepository } from "./application/repositories/widget-activities.repository";
import { WidgetReadRepository } from "./application/repositories/widget-read.repository";
import { WidgetsRepository } from "./application/repositories/widgets.repository";
import { ExampleWidgetActivitySubscriber } from "./application/subscribers/example-widget-activity.subscriber";
import { CreateWidgetCommand } from "./application/use-cases/commands/create-widget.command";
import { RenameWidgetCommand } from "./application/use-cases/commands/rename-widget.command";
import { GetWidgetQuery } from "./application/use-cases/queries/get-widget.query";
import { ExampleWidgetProjector } from "./infra/persistence/mongodb/projectors/example-widget.projector";
import { MongoWidgetReadRepository } from "./infra/persistence/mongodb/repositories/mongo-widget-read.repository";
import { exampleWidgetViewDefinition } from "./infra/persistence/mongodb/schemas/example-widget.view";
import { PrismaWidgetActivitiesRepository } from "./infra/persistence/prisma/repositories/prisma-widget-activities.repository";
import { PrismaWidgetsRepository } from "./infra/persistence/prisma/repositories/prisma-widgets.repository";

/**
 * The whole module but its HTTP side, which is what the worker loads
 * (ADR-0041). The use cases are exported only for `ExampleHttpModule`.
 */
@Module({
  exports: [CreateWidgetCommand, RenameWidgetCommand, GetWidgetQuery],
  imports: [MongoReadModule.forFeature([exampleWidgetViewDefinition])],
  providers: [
    CreateWidgetCommand,
    RenameWidgetCommand,
    GetWidgetQuery,
    ExampleWidgetProjector,
    ExampleWidgetActivitySubscriber,
    { provide: WidgetsRepository, useClass: PrismaWidgetsRepository },
    {
      provide: WidgetActivitiesRepository,
      useClass: PrismaWidgetActivitiesRepository,
    },
    { provide: WidgetReadRepository, useClass: MongoWidgetReadRepository },
  ],
})
export class ExampleModule {}
