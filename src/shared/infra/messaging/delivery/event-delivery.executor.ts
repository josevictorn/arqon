import { Inject, Injectable } from "@nestjs/common";
import {
  type Context,
  context,
  propagation,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import type pino from "pino";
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
  type RequestContextHandle,
  SYSTEM_ACTOR,
} from "@/shared/infra/context/als-request-context";
import { PrismaUnitOfWork } from "@/shared/infra/database/prisma/prisma-unit-of-work";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { activeSpanIds } from "@/shared/infra/observability/tracing/active-span";
import {
  type DeliveryResult,
  logExecutedDelivery,
} from "./canonical-delivery-log";
import { DeliveryLeaseLostError } from "./delivery-lease-lost.error";
import { describeDeliveryError } from "./describe-delivery-error";
import { EventDeliveryMetrics } from "./event-delivery.metrics";
import {
  type ClaimedDelivery,
  EventDeliveryQueue,
} from "./event-delivery.queue";
import {
  EventHandlerNotFoundError,
  InvalidEventEnvelopeError,
} from "./undeliverable-event.errors";

const TRACER_NAME = "event-delivery";

/** What an execution learns on its way, for its canonical log line. */
interface Execution {
  context?: RequestContextHandle;
  readonly delivery: ClaimedDelivery;
  schemaVersion?: number;
  readonly startedAt: number;
}

/**
 * Trace of the request that wrote the event. Read before the envelope is
 * validated, so that an invalid one still shows up in its trace; `extract`
 * ignores a malformed `traceparent`.
 */
const parentTraceOf = (envelope: unknown): Context => {
  const traceparent =
    typeof envelope === "object" &&
    envelope !== null &&
    "traceparent" in envelope
      ? envelope.traceparent
      : undefined;
  return propagation.extract(
    ROOT_CONTEXT,
    typeof traceparent === "string" ? { traceparent } : {}
  );
};

/**
 * Runs one claimed delivery (ADR-0039, item 5): the effects of the handler and
 * the `DELETE` of the delivery commit together, or neither does.
 *
 * It is the log and trace boundary of the delivery (item 9): each execution
 * has one `CONSUMER` span, parent of all the handler does, one canonical
 * `event.delivery.*` line and one observation of the duration histogram.
 */
@Injectable()
export class EventDeliveryExecutor {
  private readonly timeoutMs: number;

  constructor(
    private readonly queue: EventDeliveryQueue,
    private readonly subscriptions: IntegrationEventSubscriptions,
    private readonly uow: PrismaUnitOfWork,
    private readonly requestContext: AlsRequestContext,
    env: EnvService,
    @Inject(ROOT_LOGGER) private readonly logger: pino.Logger,
    private readonly metrics: EventDeliveryMetrics
  ) {
    this.timeoutMs = env.get("EVENT_HANDLER_TIMEOUT_MS");
  }

  /**
   * A failure of the handler is recorded in the delivery, never thrown. It
   * rejects only when the queue itself fails (e.g. PostgreSQL is down); the
   * lease then expires and the delivery is claimed again.
   */
  async execute(delivery: ClaimedDelivery): Promise<void> {
    const { consumer, eventId, eventName } = delivery;
    const parent = parentTraceOf(delivery.envelope);
    const span = trace.getTracer(TRACER_NAME).startSpan(
      `${eventName} process`,
      {
        attributes: {
          "messaging.consumer.group.name": consumer,
          "messaging.destination.name": eventName,
          "messaging.message.id": eventId,
          "messaging.operation.type": "process",
          "messaging.system": "postgresql",
        },
        kind: SpanKind.CONSUMER,
      },
      parent
    );
    const execution: Execution = { delivery, startedAt: performance.now() };
    await context.with(trace.setSpan(parent, span), () =>
      this.run(execution, span)
    );
  }

  private async run(execution: Execution, span: Span): Promise<void> {
    const { delivery } = execution;
    let result: DeliveryResult = { outcome: "completed" };
    try {
      const failure = await this.attempt(execution);
      if (failure === undefined) {
        return;
      }
      const { error } = failure;
      if (error instanceof DeliveryLeaseLostError) {
        // Rolled back: the delivery belongs to another claim now.
        result = { error, outcome: "lease_lost" };
        return;
      }
      result = { error, nextAttemptAt: null, outcome: "failed" };
      // The transaction is over here: the attempt survives its rollback.
      const recorded = await this.queue.fail(delivery, error, {
        retryable: !(error instanceof NonRetryableEventError),
      });
      result =
        recorded.status === "retrying"
          ? { ...result, nextAttemptAt: recorded.nextAttemptAt }
          : { error, outcome: recorded.status };
    } finally {
      this.report(execution, result, span);
    }
  }

  /** `undefined` on success. Never rejects. */
  private async attempt(
    execution: Execution
  ): Promise<{ readonly error: unknown } | undefined> {
    try {
      const result = await this.deliver(execution);
      return result.isRight() ? undefined : { error: result.value };
    } catch (error) {
      return { error };
    }
  }

  private report(
    { context: handle, delivery, schemaVersion, startedAt }: Execution,
    result: DeliveryResult,
    span: Span
  ): void {
    const durationMs = performance.now() - startedAt;
    if (result.outcome !== "completed") {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: describeDeliveryError(result.error),
      });
    }
    this.metrics.recordExecution(delivery.consumer, result.outcome, durationMs);
    logExecutedDelivery(this.logger, {
      context: handle,
      delivery,
      durationMs,
      result,
      schemaVersion,
      span: activeSpanIds(),
    });
    span.end();
  }

  private deliver(execution: Execution): Promise<Either<unknown, unknown>> {
    const { delivery } = execution;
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
    execution.schemaVersion = event.schemaVersion;
    // `SYSTEM` actor: the `UnitOfWork` applies `SYSTEM_BYPASS` (ADR-0017). The
    // tenant of the envelope only feeds logs and derived events.
    const { correlationId, tenantId } = event;
    return this.requestContext.run(
      { actor: SYSTEM_ACTOR, correlationId, tenantId },
      () => {
        execution.context = this.requestContext.handle();
        return this.uow.executeWithTimeout(this.timeoutMs, () =>
          this.handle(handler, event, delivery)
        );
      }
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
}
