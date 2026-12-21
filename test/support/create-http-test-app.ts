import type { ModuleMetadata } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test, type TestingModuleBuilder } from "@nestjs/testing";
import type pino from "pino";
import { EnvService } from "@/shared/infra/config/env.service";
import { configureHttpApp } from "@/shared/infra/http/bootstrap/configure-http-app";
import { createFastifyAdapter } from "@/shared/infra/http/bootstrap/create-fastify-adapter";
import { LOG_DESTINATION } from "@/shared/infra/observability/logging/root-logger";
import { AppModule } from "../../src/app.module";

export interface HttpTestAppOptions {
  /** Last say on the module before `compile()`, e.g. `overrideProvider`. */
  readonly configure?: (builder: TestingModuleBuilder) => void;
  /**
   * Runs after `configureHttpApp` and before `app.init()`, e.g. to add a
   * Fastify hook after the production ones.
   */
  readonly configureApp?: (app: NestFastifyApplication) => void;
  /** Captures the log lines (e.g. `LogCapture.stream`) instead of stdout. */
  readonly logDestination?: pino.DestinationStream;
}

/**
 * Boots the real `AppModule` (plus `extraImports`) with the same HTTP setup as
 * `main.ts`: Fastify adapter, Helmet, CORS, the Problem Details filter and the
 * canonical log line.
 */
export const createHttpTestApp = async (
  extraImports: NonNullable<ModuleMetadata["imports"]> = [],
  options: HttpTestAppOptions = {}
): Promise<NestFastifyApplication> => {
  const builder = Test.createTestingModule({
    imports: [AppModule, ...extraImports],
  });
  if (options.logDestination !== undefined) {
    builder.overrideProvider(LOG_DESTINATION).useValue(options.logDestination);
  }
  options.configure?.(builder);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    createFastifyAdapter({
      TRUST_PROXY: moduleRef.get(EnvService).get("TRUST_PROXY"),
    })
  );
  await configureHttpApp(app);
  options.configureApp?.(app);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
};
