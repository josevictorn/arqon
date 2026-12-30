import { describe, expect, it } from "vitest";
import { type Either, right } from "@/shared/core/logic/either";
import {
  type WidgetRenamedV1,
  widgetCreatedV1,
  widgetRenamedV1,
} from "@/test/support/event-contracts/widget-events.contract";
import { NonRetryableEventError } from "./non-retryable-event.error";
import { OnIntegrationEvent } from "./on-integration-event.decorator";

const TWO_CONTRACTS_ERROR = /TwoContracts\.handle has more than one/u;

describe("@OnIntegrationEvent", () => {
  it("throws for two contracts on the same method", () => {
    expect(() => {
      class TwoContracts {
        @OnIntegrationEvent(widgetCreatedV1)
        @OnIntegrationEvent(widgetRenamedV1)
        handle(): Promise<Either<never, void>> {
          return Promise.resolve(right(undefined));
        }
      }
      return TwoContracts;
    }).toThrow(TWO_CONTRACTS_ERROR);
  });

  it("rejects at compile time a handler that does not match the contract", () => {
    class Mistyped {
      // @ts-expect-error: a handler returns Promise<Either<...>>.
      @OnIntegrationEvent(widgetRenamedV1)
      wrongReturn(_event: WidgetRenamedV1): Promise<void> {
        return Promise.resolve();
      }

      // @ts-expect-error: the event of the handler is not the one of the contract.
      @OnIntegrationEvent(widgetRenamedV1)
      wrongEvent(_event: {
        readonly payload: { readonly amount: number };
      }): Promise<Either<never, void>> {
        return Promise.resolve(right(undefined));
      }
    }

    expect(Mistyped).toBeDefined();
  });
});

describe("NonRetryableEventError", () => {
  it("keeps its name and cause", () => {
    const cause = new Error("gone");
    const error = new NonRetryableEventError("cannot be fixed", { cause });

    expect(error).toMatchObject({ cause, name: "NonRetryableEventError" });
  });
});
