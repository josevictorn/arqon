import { Injectable } from "@nestjs/common";
import { Logger } from "nestjs-pino";

/**
 * Nest's own logger (`app.useLogger`) over `nestjs-pino`. Framework chatter
 * (`log`: "Mapped route", "Nest application successfully started"...) goes
 * out as `debug`: `info` and above belong to the boundaries (ADR-0013 §1).
 * `warn` / `error` / `fatal` keep their level.
 */
@Injectable()
export class NestPinoLogger extends Logger {
  override log(message: unknown, ...optionalParams: unknown[]): void {
    this.debug(message, ...optionalParams);
  }
}
