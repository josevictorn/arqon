import { Global, Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import type pino from "pino";
import { RequestContextPort } from "@/shared/application/context/request-context.port";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import { LoggerPort } from "@/shared/application/logging/logger.port";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { AlsLogContext } from "./als-log-context";
import { NestPinoLogger } from "./nest-pino-logger";
import { PinoLoggerAdapter } from "./pino-logger.adapter";
import { ROOT_LOGGER, RootLoggerModule } from "./root-logger";

/**
 * Logging of the app (T3.08a, ADR-0013): the root Pino logger, `LoggerPort`,
 * `LogContextPort` and `nestjs-pino` (Nest's own logger) over that same
 * logger. The canonical HTTP line is the hook of `configureHttpApp`.
 */
@Global()
@Module({
  exports: [LoggerPort, LogContextPort, NestPinoLogger, RootLoggerModule],
  imports: [
    RootLoggerModule,
    LoggerModule.forRootAsync({
      imports: [RootLoggerModule],
      inject: [ROOT_LOGGER, RequestContextPort],
      useFactory: (
        logger: pino.Logger,
        requestContext: RequestContextPort
      ) => ({
        pinoHttp: {
          // No request/response auto-log: the canonical line replaces it.
          autoLogging: false,
          customAttributeKeys: { reqId: "correlationId" },
          genReqId: () =>
            requestContext.current()?.correlationId ??
            UniqueEntityID.create().toString(),
          logger,
          // `req.log` binds only the correlation id, never the raw headers.
          quietReqLogger: true,
        },
      }),
    }),
  ],
  providers: [
    NestPinoLogger,
    { provide: LoggerPort, useClass: PinoLoggerAdapter },
    { provide: LogContextPort, useClass: AlsLogContext },
  ],
})
export class LoggingModule {}
