import "reflect-metadata";
import { configureHttpApp } from "@/shared/infra/http/bootstrap/configure-http-app";
import { runHttpProcess } from "@/shared/infra/http/bootstrap/run-http-process";
import { AppModule } from "./app.module";

runHttpProcess({
  configure: configureHttpApp,
  module: (env) => AppModule.register({ runWorkers: env.RUN_WORKERS_IN_API }),
  port: (env) => env.PORT,
});
