import type { DynamicModule, Type } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type pino from "pino";
import type { Env } from "@/shared/infra/config/env.schema";
import { formatEnvInvalidLine, loadEnv } from "@/shared/infra/config/load-env";
import {
  createPinoLogger,
  createStdoutDestination,
} from "@/shared/infra/observability/logging/pino-options";
import {
  logBootstrapCompleted,
  logBootstrapFailed,
  registerGracefulShutdown,
} from "@/shared/infra/observability/logging/process-lifecycle";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { shutdownTracing } from "@/shared/infra/observability/tracing/start-tracing";
import { createFastifyAdapter } from "./create-fastify-adapter";

export interface HttpProcess {
  /** HTTP setup, before the app listens. */
  readonly configure: (app: NestFastifyApplication) => Promise<void>;
  readonly module: (env: Env) => DynamicModule | Type;
  readonly port: (env: Env) => number;
}

const bootstrap = async (definition: HttpProcess): Promise<void> => {
  const env = loadEnv();
  if (env.isLeft()) {
    process.stderr.write(formatEnvInvalidLine(env.value));
    process.exitCode = 1;
    return;
  }

  try {
    // `abortOnError: false` rethrows boot errors to the `catch` below, and
    // without `autoFlushLogs` Nest never prints its buffer via ConsoleLogger.
    const app = await NestFactory.create<NestFastifyApplication>(
      definition.module(env.value),
      createFastifyAdapter(env.value),
      { abortOnError: false, autoFlushLogs: false, bufferLogs: true }
    );
    await definition.configure(app);

    const logger = app.get<symbol, pino.Logger>(ROOT_LOGGER);
    const port = definition.port(env.value);
    await app.listen(port, "0.0.0.0");
    // Spans of the last requests are flushed only after the app stops taking them.
    registerGracefulShutdown(
      {
        close: async () => {
          await app.close();
          await shutdownTracing();
        },
      },
      logger
    );
    logBootstrapCompleted(logger, { nodeEnv: env.value.NODE_ENV, port });
  } catch (error) {
    // The Nest container may not exist: a standalone logger, synchronous so
    // the line is out before `exit`.
    logBootstrapFailed(
      createPinoLogger(env.value, createStdoutDestination()),
      error
    );
    process.exit(1);
  }
};

/** Boot, lifecycle logs and graceful shutdown shared by `main.ts` and `main.worker.ts`. */
export const runHttpProcess = (definition: HttpProcess): void => {
  bootstrap(definition).catch((error: unknown) => {
    process.stderr.write(`Bootstrap failed: ${String(error)}\n`);
    process.exitCode = 1;
  });
};
