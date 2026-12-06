import { Inject, Injectable } from "@nestjs/common";
import type pino from "pino";
import { RequestContextPort } from "@/shared/application/context/request-context.port";
import {
  type LogAttributes,
  LoggerPort,
} from "@/shared/application/logging/logger.port";
import { ROOT_LOGGER } from "./root-logger";
import {
  sanitizeLogAttributes,
  sanitizeLogMessage,
} from "./sanitize-log-attributes";

/**
 * `LoggerPort` over the root Pino logger: `debug` only, sanitized, tagged
 * with the `correlationId` / `tenantId` of the current unit of work. Free in
 * production (`LOG_LEVEL=info`): nothing is built when `debug` is off.
 */
@Injectable()
export class PinoLoggerAdapter extends LoggerPort {
  constructor(
    @Inject(ROOT_LOGGER) private readonly logger: pino.Logger,
    private readonly requestContext: RequestContextPort
  ) {
    super();
  }

  debug(message: string, meta: LogAttributes = {}): void {
    if (!this.logger.isLevelEnabled("debug")) {
      return;
    }
    const context = this.requestContext.current();
    this.logger.debug(
      {
        ...sanitizeLogAttributes(meta),
        correlationId: context?.correlationId ?? null,
        tenantId: context?.tenantId ?? null,
      },
      sanitizeLogMessage(message)
    );
  }
}
