import { Module } from "@nestjs/common";
import { EventDeliveryRedrive } from "@/shared/infra/messaging/event-delivery.redrive";
import { AppModule } from "../app.module";

/**
 * The whole app without its workers: only the business modules know which
 * consumers exist, and the command warns about a name that does not.
 */
@Module({
  imports: [AppModule.register({ runWorkers: false })],
  providers: [EventDeliveryRedrive],
})
export class EventsRedriveModule {}
