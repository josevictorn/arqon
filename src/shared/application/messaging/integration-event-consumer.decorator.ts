import { SetMetadata } from "@nestjs/common";

export const INTEGRATION_EVENT_CONSUMER_METADATA = Symbol(
  "INTEGRATION_EVENT_CONSUMER_METADATA"
);

export interface IntegrationEventConsumerMetadata {
  /**
   * `<ctx>.<kebab-name>`, e.g. `billing.overview-projector`. Persisted in
   * `event_deliveries.consumer`: renaming it needs a migration (ADR-0039).
   */
  readonly name: string;
}

/**
 * Marks a singleton provider as a consumer of Integration Events (ADR-0038,
 * ADR-0039): a projector or a subscriber. Its methods subscribe with
 * `@OnIntegrationEvent`. Only stores metadata; the consumers are discovered
 * and validated at boot.
 *
 * @example
 * ```ts
 * @Injectable()
 * @IntegrationEventConsumer({ name: "billing.on-organization-created-subscriber" })
 * export class OnOrganizationCreatedSubscriber {
 *   @OnIntegrationEvent(organizationCreatedV1)
 *   handle(event: OrganizationCreatedV1) { ... }
 * }
 * ```
 */
export const IntegrationEventConsumer = (
  metadata: IntegrationEventConsumerMetadata
): ClassDecorator => SetMetadata(INTEGRATION_EVENT_CONSUMER_METADATA, metadata);
