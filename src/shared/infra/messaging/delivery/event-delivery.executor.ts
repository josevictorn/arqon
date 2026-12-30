import { Injectable } from "@nestjs/common";
import { context, propagation, ROOT_CONTEXT } from "@opentelemetry/api";
import {
  IntegrationEventSubscriptions,
  type RegisteredEventHandler,
} from "@/shared/application/messaging/integration-event-subscriptions";
import { NonRetryableEventError } from "@/shared/application/messaging/non-retryable-event.error";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";
import { type Either, right } from "@/shared/core/logic/either";
import { EnvService } from "@/shared/infra/config/env.service";
import {
  AlsRequestContext,
  SYSTEM_ACTOR,
} from "@/shared/infra/context/als-request-context";
import { PrismaUnitOfWork } from "@/shared/infra/database/prisma/prisma-unit-of-work";
import { DeliveryLeaseLostError } from "./delivery-lease-lost.error";
import {
  type ClaimedDelivery,
  EventDeliveryQueue,
} from "./event-delivery.queue";
import {
  EventHandlerNotFoundError,
  InvalidEventEnvelopeError,
} from "./undeliverable-event.errors";

/**
 * Runs one claimed delivery (ADR-0039, item 5): the effects of the handler and
 * the `DELETE` of the delivery commit together, or neither does.
 */
@Injectable()
export class EventDeliveryExecutor {
  private readonly timeoutMs: number;

  constructor(
    private readonly queue: EventDeliveryQueue,
    private readonly subscriptions: IntegrationEventSubscriptions,
    private readonly uow: PrismaUnitOfWork,
    private readonly requestContext: AlsRequestContext,
    env: EnvService
  ) {
    this.timeoutMs = env.get("EVENT_HANDLER_TIMEOUT_MS");
  }

  /**
   * A failure of the handler is recorded in the delivery, never thrown. It
   * rejects only when the queue itself fails (e.g. PostgreSQL is down); the
   * lease then expires and the delivery is claimed again.
   */
  async execute(delivery: ClaimedDelivery): Promise<void> {
    let error: unknown;
    try {
      const result = await this.deliver(delivery);
      if (result.isRight()) {
        return;
      }
      error = result.value;
    } catch (thrown) {
      if (thrown instanceof DeliveryLeaseLostError) {
        return; // Rolled back: the delivery belongs to another claim now.
      }
      error = thrown;
    }
    // The transaction is over here: the attempt survives its rollback.
    await this.queue.fail(delivery, error, {
      retryable: !(error instanceof NonRetryableEventError),
    });
  }

  private deliver(
    delivery: ClaimedDelivery
  ): Promise<Either<unknown, unknown>> {
    const { consumer, eventName } = delivery;
    const handler = this.subscriptions.handlerFor(consumer, eventName);
    if (handler === undefined) {
      throw new EventHandlerNotFoundError(consumer, eventName);
    }
    const envelope = handler.contract.parse(delivery.envelope);
    if (envelope.isLeft()) {
      throw new InvalidEventEnvelopeError(eventName, { cause: envelope.value });
    }
    const event = envelope.value;
    return this.inContextOf(event, () =>
      this.uow.executeWithTimeout(this.timeoutMs, () =>
        this.handle(handler, event, delivery)
      )
    );
  }

  private async handle(
    handler: RegisteredEventHandler,
    event: IntegrationEventEnvelope<unknown>,
    delivery: ClaimedDelivery
  ): Promise<Either<unknown, unknown>> {
    const result = await handler.handle(event, {
      attempt: delivery.attempts,
      consumer: delivery.consumer,
      orderingKey: delivery.orderingKey,
    });
    if (result.isLeft()) {
      return result;
    }
    await this.queue.complete(delivery);
    return right(undefined);
  }

  /**
   * `SYSTEM` actor: the `UnitOfWork` applies `SYSTEM_BYPASS` (ADR-0017). The
   * tenant of the envelope only feeds logs and derived events.
   */
  private inContextOf<T>(
    event: IntegrationEventEnvelope<unknown>,
    fn: () => T
  ): T {
    const { correlationId, tenantId, traceparent } = event;
    const trace = propagation.extract(
      ROOT_CONTEXT,
      traceparent === null ? {} : { traceparent }
    );
    return context.with(trace, () =>
      this.requestContext.run(
        { actor: SYSTEM_ACTOR, correlationId, tenantId },
        fn
      )
    );
  }
}
