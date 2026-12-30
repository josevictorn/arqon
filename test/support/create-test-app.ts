import type { InjectionToken, ModuleMetadata, Type } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test, type TestingModuleBuilder } from "@nestjs/testing";
import type pino from "pino";

/** A provider swapped before `compile()`, e.g. a gateway for its fake. */
export type ProviderOverride =
  | { readonly provide: InjectionToken; readonly useValue: unknown }
  | { readonly provide: InjectionToken; readonly useClass: Type };

export interface CreateTestAppOptions {
  /** Last say on the module before `compile()`, after `overrides`. */
  readonly configure?: (builder: TestingModuleBuilder) => void;
  /**
   * Runs after `configureHttpApp` and before `app.init()`, e.g. to add a
   * Fastify hook after the production ones.
   */
  readonly configureApp?: (app: NestFastifyApplication) => void;
  /** Modules added next to `AppModule`, e.g. `HttpFixturesModule`. */
  readonly imports?: NonNullable<ModuleMetadata["imports"]>;
  /** Captures the log lines (e.g. `LogCapture.stream`) instead of stdout. */
  readonly logDestination?: pino.DestinationStream;
  /** Providers swapped in the whole graph, e.g. `CacheGateway` → fake. */
  readonly overrides?: readonly ProviderOverride[];
}

export interface TestApp {
  readonly app: NestFastifyApplication;
  readonly close: () => Promise<void>;
  /** `app.inject`: a request through Fastify, without a socket. */
  readonly inject: NestFastifyApplication["inject"];
}

const applyOverride = (
  builder: TestingModuleBuilder,
  override: ProviderOverride
): void => {
  const target = builder.overrideProvider(override.provide);
  if ("useClass" in override) {
    target.useClass(override.useClass);
    return;
  }
  target.useValue(override.useValue);
};

/**
 * Boots the real `AppModule` with the same HTTP setup as `main.ts` (Fastify
 * adapter, Helmet, CORS, the Problem Details filter and the canonical log
 * line) against the PostgreSQL schema, MongoDB database and Redis namespace
 * of the running file (`test/setup-e2e.ts`, T3.11).
 *
 * `RUN_WORKERS_IN_API` is `false` here (`test/setup-e2e.ts`). To load the
 * `WorkersModule`, `vi.stubEnv("RUN_WORKERS_IN_API", "true")` before the call.
 *
 * Call it in `beforeAll`. The app is imported here, not at the top of the
 * file, so no module can read the database URLs before the setup points them
 * at the file's own stores.
 */
export const createTestApp = async (
  options: CreateTestAppOptions = {}
): Promise<TestApp> => {
  const [
    { AppModule },
    { EnvService },
    { InvalidEnvError, parseProcessEnv },
    { configureHttpApp },
    { createFastifyAdapter },
    { LOG_DESTINATION },
  ] = await Promise.all([
    import("../../src/app.module"),
    import("@/shared/infra/config/env.service"),
    import("@/shared/infra/config/load-env"),
    import("@/shared/infra/http/bootstrap/configure-http-app"),
    import("@/shared/infra/http/bootstrap/create-fastify-adapter"),
    import("@/shared/infra/observability/logging/root-logger"),
  ]);

  const env = parseProcessEnv();
  if (env.isLeft()) {
    throw new InvalidEnvError(env.value);
  }

  const builder = Test.createTestingModule({
    imports: [
      AppModule.register({ runWorkers: env.value.RUN_WORKERS_IN_API }),
      ...(options.imports ?? []),
    ],
  });
  if (options.logDestination !== undefined) {
    builder.overrideProvider(LOG_DESTINATION).useValue(options.logDestination);
  }
  for (const override of options.overrides ?? []) {
    applyOverride(builder, override);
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

  return {
    app,
    close: () => app.close(),
    inject: app.inject.bind(app),
  };
};
