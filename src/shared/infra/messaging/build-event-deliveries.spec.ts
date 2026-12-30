import { describe, expect, it } from "vitest";
import { InvalidOrderingKeyError } from "@/shared/application/unit-of-work";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";
import { fakeSubscriptions } from "@/test/fakes/fake-subscriptions";
import { buildEventDeliveries } from "./build-event-deliveries";

const EVENT = "testing.probe.created.v1";

const envelope = (
  eventId: string,
  eventName = EVENT
): IntegrationEventEnvelope<unknown> => ({
  actor: {
    actorId: null,
    actorType: "SYSTEM",
    ipAddress: null,
    userAgent: null,
  },
  aggregateId: `aggregate-of-${eventId}`,
  aggregateVersion: 1,
  correlationId: "corr",
  eventId,
  eventName: eventName as typeof EVENT,
  occurredAt: "2026-12-30T00:00:00.000Z",
  payload: {},
  schemaVersion: 1,
  tenantId: null,
  traceparent: null,
});

const errorOf = (orderingKey: () => string): unknown => {
  try {
    buildEventDeliveries(
      [envelope("e1")],
      fakeSubscriptions({ [EVENT]: [{ consumer: "a.one", orderingKey }] })
    );
  } catch (error) {
    return error;
  }
};

describe("buildEventDeliveries", () => {
  it("creates one delivery per event and consumer, in event order", () => {
    const deliveries = buildEventDeliveries(
      [envelope("e1"), envelope("e2"), envelope("e3", "testing.other.done.v1")],
      fakeSubscriptions({
        [EVENT]: [
          "a.one",
          { consumer: "b.two", orderingKey: (event) => `key-${event.eventId}` },
        ],
      })
    );

    expect(deliveries).toEqual([
      {
        consumer: "a.one",
        eventId: "e1",
        eventName: EVENT,
        orderingKey: "aggregate-of-e1",
      },
      {
        consumer: "b.two",
        eventId: "e1",
        eventName: EVENT,
        orderingKey: "key-e1",
      },
      {
        consumer: "a.one",
        eventId: "e2",
        eventName: EVENT,
        orderingKey: "aggregate-of-e2",
      },
      {
        consumer: "b.two",
        eventId: "e2",
        eventName: EVENT,
        orderingKey: "key-e2",
      },
    ]);
  });

  it.each([
    ["an empty string", ""],
    ["undefined", undefined],
    ["a number", 42],
    ["a promise", Promise.resolve("key")],
  ])("rejects an orderingKey that returns %s", (_name, key) => {
    const error = errorOf(() => key as string);

    expect(error).toBeInstanceOf(InvalidOrderingKeyError);
    expect((error as Error).message).toContain("a.one");
    expect((error as Error).message).toContain(EVENT);
  });

  it("keeps the original error as cause when orderingKey throws", () => {
    const cause = new Error("no key");
    const error = errorOf(() => {
      throw cause;
    });

    expect(error).toBeInstanceOf(InvalidOrderingKeyError);
    expect((error as Error).cause).toBe(cause);
  });
});
