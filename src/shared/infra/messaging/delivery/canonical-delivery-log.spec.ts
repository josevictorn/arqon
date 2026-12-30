import { describe, expect, it } from "vitest";
import { NonRetryableEventError } from "@/shared/application/messaging/non-retryable-event.error";
import { deadReasonOf } from "./canonical-delivery-log";
import {
  EventHandlerNotFoundError,
  InvalidEventEnvelopeError,
} from "./undeliverable-event.errors";

describe("deadReasonOf", () => {
  it.each([
    [new InvalidEventEnvelopeError("a.b.v1", {}), "invalid_envelope"],
    [new EventHandlerNotFoundError("a.b", "a.b.v1"), "no_handler"],
    [new NonRetryableEventError("no"), "non_retryable"],
    [new Error("again and again"), "max_attempts"],
    ["not an error", "max_attempts"],
  ])("tells why %s is dead", (error, reason) => {
    expect(deadReasonOf(error)).toBe(reason);
  });
});
