import { Module } from "@nestjs/common";
import { ExampleModule } from "./example.module";
import { ExampleWidgetsController } from "./presentation/http/controllers/example-widgets.controller";

/** The HTTP side of the module: only the API loads it (ADR-0041). */
@Module({
  controllers: [ExampleWidgetsController],
  imports: [ExampleModule],
})
export class ExampleHttpModule {}
