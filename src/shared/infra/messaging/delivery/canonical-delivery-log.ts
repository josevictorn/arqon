import type pino from "pino";
import { NonRetryableEventError } from "@/shared/application/messaging/non-retryable-event.error";
import type { RequestContextHandle } from "@/shared/infra/context/als-request-context";
import { sanitizeLogAttributes } from "@/shared/infra/observability/logging/sanitize-log-attributes";
import type { SpanIds } from "@/shared/infra/observability/tracing/active-span";
import { describeDeliveryError } from "./describe-delivery-error";
import type { ClaimedDelivery } from "./event-delivery.queue";
import {
  EventHandlerNotFoundError,
  InvalidEventEnvelopeError,
} from "./undeliverable-event.errors";

/** How one execution of a delivery ended; label `outcome` of its histogram. */
export type DeliveryOutcome = "completed" | "dead" | "failed" | "lease_lost";

/** Why a delivery became `FAILED`. */
export type DeadReason =
  | "invalid_envelope"
  | "max_attempts"
  | "no_handler"
  | "non_retryable";

export type DeliveryResult =
  | { readonly outcome: "completed" }
  | {
      readonly error: unknown;
      /** `null`: the failure could not be recorded; the lease will expire. */
      readonly nextAttemptAt: Date | null;
      readonly outcome: "failed";
    }
  | { readonly error: unknown; readonly outcome: "dead" | "lease_lost" };

export interface ExecutedDelivery {
  /** `undefined` when the handler never started (e.g. invalid envelope). */
  readonly context: RequestContextHandle | undefined;
  readonly delivery: ClaimedDelivery;
  readonly durationMs: number;
  readonly result: DeliveryResult;
  /** From the validated envelope. */
  readonly schemaVersion: number | undefined;
  readonly span: SpanIds | undefined;
}

/** ADR-0013 §3: `error` only for what needs someone to act. */
const LEVELS = {
  completed: "info",
  dead: "error",
  failed: "warn",
  lease_lost: "warn",
} as const satisfies Record<DeliveryOutcome, pino.Level>;

export const deadReasonOf = (error: unknown): DeadReason => {
  if (error instanceof InvalidEventEnvelopeError) {
    return "invalid_envelope";
  }
  if (error instanceof EventHandlerNotFoundError) {
    return "no_handler";
  }
  return error instanceof NonRetryableEventError
    ? "non_retryable"
    : "max_attempts";
};

/**
 * Fields of the outcome. `error` has names and codes only, like `last_error`:
 * a message may carry personal data. The full `err` (message and stack) is
 * only in `dead`, as in the HTTP `5xx`. A `DomainError` has no stack.
 */
const resultFields = (result: DeliveryResult): Record<string, unknown> => {
  if (result.outcome === "completed") {
    return {};
  }
  const error = describeDeliveryError(result.error);
  if (result.outcome === "failed") {
    return {
      error,
      nextAttemptAt: result.nextAttemptAt?.toISOString() ?? null,
    };
  }
  if (result.outcome === "lease_lost") {
    return { error };
  }
  return {
    error,
    reason: deadReasonOf(result.error),
    ...(result.error instanceof Error ? { err: result.error } : {}),
  };
};

/**
 * Canonical log line of the delivery boundary (ADR-0013, ADR-0039 item 9):
 * exactly one `event.delivery.*` line per execution. Its own fields win over
 * the ones the handler set through `LogContextPort`.
 */
export const logExecutedDelivery = (
  logger: pino.Logger,
  {
    context,
    delivery,
    durationMs,
    result,
    schemaVersion,
    span,
  }: ExecutedDelivery
): void => {
  const { consumer, eventName } = delivery;
  const current = context?.current();
  logger[LEVELS[result.outcome]](
    {
      ...sanitizeLogAttributes(context?.logAttributes() ?? {}),
      attempt: delivery.attempts,
      consumer,
      correlationId: current?.correlationId ?? null,
      deliveryId: delivery.id,
      durationMs: Math.round(durationMs),
      event: `event.delivery.${result.outcome}`,
      eventId: delivery.eventId,
      eventName,
      schemaVersion: schemaVersion ?? null,
      spanId: span?.spanId ?? null,
      tenantId: current?.tenantId ?? null,
      traceId: span?.traceId ?? null,
      ...resultFields(result),
    },
    `${eventName} → ${consumer} ${result.outcome}`
  );
};
