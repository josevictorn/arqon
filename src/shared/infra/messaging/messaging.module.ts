import { Global, Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import { IntegrationEventConsumersExplorer } from "./consumers/integration-event-consumers.explorer";
import { IntegrationEventSubscriptionsRegistry } from "./consumers/integration-event-subscriptions.registry";

/**
 * Registry of the Integration Event consumers (T4.10a, ADR-0039). Loaded by
 * the API (fan-out of the deliveries) **and** by the worker (execution). What
 * runs in the background goes in the `WorkersModule`, never here.
 */
@Global()
@Module({
  exports: [IntegrationEventSubscriptions],
  imports: [DiscoveryModule],
  providers: [
    IntegrationEventSubscriptionsRegistry,
    IntegrationEventConsumersExplorer,
    {
      provide: IntegrationEventSubscriptions,
      useExisting: IntegrationEventSubscriptionsRegistry,
    },
  ],
})
export class MessagingModule {}
