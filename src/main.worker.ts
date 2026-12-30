import "reflect-metadata";
import { configureHttpPlatform } from "@/shared/infra/http/bootstrap/configure-http-platform";
import { runHttpProcess } from "@/shared/infra/http/bootstrap/run-http-process";
import { WorkerAppModule } from "./worker-app.module";

/**
 * Worker process (T4.03a, ADR-0039). Start it with `pnpm start:worker`: the
 * script sets `PROCESS_ROLE=worker`, which the preloaded `instrumentation.ts`
 * needs to name the service.
 */
runHttpProcess({
  configure: configureHttpPlatform,
  module: () => WorkerAppModule,
  port: (env) => env.WORKER_PORT,
});
