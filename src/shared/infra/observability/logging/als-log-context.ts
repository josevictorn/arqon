import { Injectable } from "@nestjs/common";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import type { LogAttributes } from "@/shared/application/logging/logger.port";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";

/**
 * `LogContextPort` over the `RequestContext` store (T3.05b): attributes live
 * per unit of work, so concurrent requests never see each other's. The
 * canonical line sanitizes them when it is emitted.
 */
@Injectable()
export class AlsLogContext extends LogContextPort {
  constructor(private readonly context: AlsRequestContext) {
    super();
  }

  set(attributes: LogAttributes): void {
    this.context.mergeLogAttributes(attributes);
  }
}
