import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type pino from "pino";
import { EnvService } from "@/shared/infra/config/env.service";
import { formatEnvInvalidLine, loadEnv } from "@/shared/infra/config/load-env";
import { configureHttpApp } from "@/shared/infra/http/bootstrap/configure-http-app";
import { createFastifyAdapter } from "@/shared/infra/http/bootstrap/create-fastify-adapter";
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
import { AppModule } from "./app.module";

async function bootstrap(): Promise<void> {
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
      AppModule,
      createFastifyAdapter(env.value),
      { abortOnError: false, autoFlushLogs: false, bufferLogs: true }
    );
    await configureHttpApp(app);

    const config = app.get(EnvService);
    const logger = app.get<symbol, pino.Logger>(ROOT_LOGGER);
    const port = config.get("PORT");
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
    logBootstrapCompleted(logger, { nodeEnv: config.get("NODE_ENV"), port });
  } catch (error) {
    // The Nest container may not exist: a standalone logger, synchronous so
    // the line is out before `exit`.
    logBootstrapFailed(
      createPinoLogger(env.value, createStdoutDestination()),
      error
    );
    process.exit(1);
  }
}

bootstrap().catch((error: unknown) => {
  process.stderr.write(`Bootstrap failed: ${String(error)}\n`);
  process.exitCode = 1;
});
