import { Global, Module } from "@nestjs/common";
import { RequestContextPort } from "@/shared/application/context/request-context.port";
import { AlsRequestContext } from "./als-request-context";

/**
 * One `AlsRequestContext` for the whole app: boundaries open contexts on it,
 * everyone else reads it through `RequestContextPort`.
 */
@Global()
@Module({
  exports: [AlsRequestContext, RequestContextPort],
  providers: [
    AlsRequestContext,
    { provide: RequestContextPort, useExisting: AlsRequestContext },
  ],
})
export class RequestContextModule {}
