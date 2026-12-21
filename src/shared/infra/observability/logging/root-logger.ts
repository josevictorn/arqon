import { Module } from "@nestjs/common";
import type pino from "pino";
import { EnvService } from "@/shared/infra/config/env.service";
import { isOtlpLogsEnabled } from "@/shared/infra/observability/tracing/otlp-logs";
import { withOtlpLogStream } from "./otlp-log-stream";
import { createLogDestination, createPinoLogger } from "./pino-options";

/**
 * Where the root logger writes (`pino.DestinationStream`). Tests override it
 * to capture the lines: `createHttpTestApp(..., { logDestination })`.
 */
export const LOG_DESTINATION = Symbol("LOG_DESTINATION");

/**
 * The Pino logger of this app (`pino.Logger`): boundaries (canonical lines,
 * lifecycle) and `LoggerPort` write here. One per Nest app, never the
 * process-wide singleton of `nestjs-pino`, so each app keeps its own options.
 * It writes to `LOG_DESTINATION` and, with `OTEL_LOGS_EXPORTER=otlp`, ships
 * the same serialized lines via OTLP (`OtlpLogStream`, ADR-0034).
 */
export const ROOT_LOGGER = Symbol("ROOT_LOGGER");

@Module({
  exports: [LOG_DESTINATION, ROOT_LOGGER],
  providers: [
    {
      inject: [EnvService],
      provide: LOG_DESTINATION,
      useFactory: (env: EnvService): pino.DestinationStream =>
        createLogDestination(env.get("NODE_ENV")),
    },
    {
      inject: [EnvService, LOG_DESTINATION],
      provide: ROOT_LOGGER,
      useFactory: (
        env: EnvService,
        destination: pino.DestinationStream
      ): pino.Logger =>
        createPinoLogger(
          {
            LOG_LEVEL: env.get("LOG_LEVEL"),
            NODE_ENV: env.get("NODE_ENV"),
            OTEL_SERVICE_NAME: env.get("OTEL_SERVICE_NAME"),
          },
          withOtlpLogStream(
            destination,
            isOtlpLogsEnabled({
              OTEL_LOGS_EXPORTER: env.get("OTEL_LOGS_EXPORTER"),
              OTEL_SDK_DISABLED: env.get("OTEL_SDK_DISABLED"),
            })
          )
        ),
    },
  ],
})
export class RootLoggerModule {}
