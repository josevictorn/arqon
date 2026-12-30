import "reflect-metadata";
import { Module } from "@nestjs/common";
import { configureHttpPlatform } from "@/shared/infra/http/bootstrap/configure-http-platform";
import { runHttpProcess } from "@/shared/infra/http/bootstrap/run-http-process";
import { WorkerAppModule } from "../../src/worker-app.module";
import { SlowWidgetConsumer } from "./slow-widget-consumer";

@Module({ imports: [WorkerAppModule], providers: [SlowWidgetConsumer] })
class SlowWorkerAppModule {}

/** `main.worker.ts` plus one slow consumer (`test/worker-process.e2e-spec.ts`). */
runHttpProcess({
  configure: configureHttpPlatform,
  module: () => SlowWorkerAppModule,
  port: (env) => env.WORKER_PORT,
});
