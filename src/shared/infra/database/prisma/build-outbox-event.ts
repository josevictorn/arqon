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
import type { Prisma } from "./generated/client";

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
): Prisma.OutboxEventCreateManyInput => {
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
  // Kafka header names of ADR-0019; null values are left out.
  const headers: Record<string, string> = {
    "correlation-id": data.correlationId,
    "event-id": data.eventId,
    "event-name": data.eventName,
    "schema-version": String(data.schemaVersion),
    ...(data.tenantId === null ? {} : { "tenant-id": data.tenantId }),
    ...(data.traceparent === null ? {} : { traceparent: data.traceparent }),
  };

  return {
    aggregateId: data.aggregateId,
    eventVersion: data.schemaVersion,
    headers,
    id: data.eventId,
    occurredAt: new Date(data.occurredAt),
    // The envelope is JSON-only by contract (ADR-0020); the round trip only
    // turns the validated value into Prisma's JSON input type.
    payload: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonObject,
    topic: contract.topic,
  };
};
