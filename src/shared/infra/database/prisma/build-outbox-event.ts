import { context, propagation } from "@opentelemetry/api";
import type { z } from "zod";
import type { RequestContext } from "@/shared/application/context/request-context.port";
import {
  type IntegrationEventInput,
  InvalidIntegrationEventError,
} from "@/shared/application/unit-of-work";
import type { IntegrationEventContract } from "@/shared/contracts/events/define-integration-event-contract";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import type { EventName } from "@/shared/core/events/event-name";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";
import type { Prisma } from "./generated/client";

export interface OutboxEvent {
  readonly envelope: IntegrationEventEnvelope<unknown>;
  readonly row: Prisma.OutboxEventCreateManyInput;
}

/** W3C `traceparent` of the active span, or `null` without one (or without OTel). */
export const currentTraceparent = (): string | null => {
  const carrier: { traceparent?: string } = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent ?? null;
};

/**
 * Builds the full envelope (ADR-0019) of an Integration Event and its
 * `outbox_events` row. The payload is validated by the contract first, then
 * the whole envelope (ADR-0020, ADR-0030 4A).
 *
 * @throws InvalidIntegrationEventError when either validation fails.
 */
export const buildOutboxEvent = <
  TName extends EventName,
  TPayload extends z.ZodObject,
>(
  contract: IntegrationEventContract<TName, TPayload>,
  event: IntegrationEventInput<TPayload>,
  requestContext: RequestContext
): OutboxEvent => {
  const payload = contract.payloadSchema.safeParse(event.payload);
  if (!payload.success) {
    throw new InvalidIntegrationEventError(contract.eventName, payload.error);
  }

  // `parse` = `envelopeSchema.safeParse`, typed as the envelope.
  const envelope = contract.parse({
    actor: requestContext.actor,
    aggregateId: event.aggregateId,
    aggregateVersion: event.aggregateVersion,
    correlationId: requestContext.correlationId,
    eventId: UniqueEntityID.create().toString(),
    eventName: contract.eventName,
    occurredAt: new Date().toISOString(),
    payload: payload.data,
    schemaVersion: contract.schemaVersion,
    tenantId: requestContext.tenantId,
    traceparent: currentTraceparent(),
  });
  if (envelope.isLeft()) {
    throw new InvalidIntegrationEventError(contract.eventName, envelope.value);
  }

  const data = envelope.value;
  return {
    envelope: data,
    row: {
      aggregateId: data.aggregateId,
      eventName: data.eventName,
      eventVersion: data.schemaVersion,
      id: data.eventId,
      occurredAt: new Date(data.occurredAt),
      // The envelope is JSON-only by contract (ADR-0020); the round trip only
      // turns the validated value into Prisma's JSON input type.
      payload: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonObject,
    },
  };
};
