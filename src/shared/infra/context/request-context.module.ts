import { Global, Module } from "@nestjs/common";
import { RequestContextPort } from "@/shared/application/context/request-context.port";
import { AlsRequestContext } from "./als-request-context";

@Global()
@Module({
  exports: [AlsRequestContext, RequestContextPort],
  providers: [
    AlsRequestContext,
    { provide: RequestContextPort, useExisting: AlsRequestContext },
  ],
})
export class RequestContextModule {}
