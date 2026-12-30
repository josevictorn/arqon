import { Inject, Injectable, type Provider, Scope } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterEach, describe, expect, it } from "vitest";
import { IntegrationEventConsumer } from "@/shared/application/messaging/integration-event-consumer.decorator";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import { OnIntegrationEvent } from "@/shared/application/messaging/on-integration-event.decorator";
import { type Either, right } from "@/shared/core/logic/either";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { buildIntegrationEventEnvelope } from "@/test/factories/integration-event-envelope.factory";
import { WidgetRecorderConsumer } from "@/test/support/event-consumer-fixtures";
import {
  widgetCreatedV1,
  widgetRenamedV1,
} from "@/test/support/event-contracts/widget-events.contract";
import { MessagingModule } from "../messaging.module";
import { SubscriptionsNotReadyError } from "./integration-event-subscriptions.registry";
import { InvalidEventConsumerError } from "./invalid-event-consumer.error";

const CREATED = widgetCreatedV1.eventName;
const RENAMED = widgetRenamedV1.eventName;

const done = (): Promise<Either<never, void>> =>
  Promise.resolve(right(undefined));

@Injectable()
@IntegrationEventConsumer({ name: "example.on-widget-created-subscriber" })
class OnWidgetCreatedSubscriber {
  @OnIntegrationEvent(widgetCreatedV1)
  handle(): Promise<Either<never, void>> {
    return done();
  }
}

@Injectable()
@IntegrationEventConsumer({ name: "example.on-widget-created-subscriber" })
class SameNameSubscriber {
  @OnIntegrationEvent(widgetRenamedV1)
  handle(): Promise<Either<never, void>> {
    return done();
  }
}

@Injectable()
@IntegrationEventConsumer({ name: "example.same-event-twice" })
class SameEventTwice {
  @OnIntegrationEvent(widgetCreatedV1)
  first(): Promise<Either<never, void>> {
    return done();
  }

  @OnIntegrationEvent(widgetCreatedV1)
  second(): Promise<Either<never, void>> {
    return done();
  }
}

@Injectable()
class NotAConsumer {
  @OnIntegrationEvent(widgetCreatedV1)
  handle(): Promise<Either<never, void>> {
    return done();
  }
}

@Injectable()
@IntegrationEventConsumer({ name: "example.no-handlers" })
class NoHandlers {}

@Injectable({ scope: Scope.REQUEST })
@IntegrationEventConsumer({ name: "example.request-scoped" })
class RequestScopedConsumer {
  @OnIntegrationEvent(widgetCreatedV1)
  handle(): Promise<Either<never, void>> {
    return done();
  }
}

@Injectable({ scope: Scope.TRANSIENT })
@IntegrationEventConsumer({ name: "example.transient" })
class TransientConsumer {
  @OnIntegrationEvent(widgetCreatedV1)
  handle(): Promise<Either<never, void>> {
    return done();
  }
}

const REQUEST_VALUE = Symbol("REQUEST_VALUE");

@Injectable()
@IntegrationEventConsumer({ name: "example.request-dependent" })
class RequestDependentConsumer {
  readonly value: unknown;

  constructor(@Inject(REQUEST_VALUE) value: unknown) {
    this.value = value;
  }

  @OnIntegrationEvent(widgetCreatedV1)
  handle(): Promise<Either<never, void>> {
    return done();
  }
}

const consumerNamed = (name: string): Provider => {
  @Injectable()
  @IntegrationEventConsumer({ name })
  class BadlyNamedConsumer {
    @OnIntegrationEvent(widgetCreatedV1)
    handle(): Promise<Either<never, void>> {
      return done();
    }
  }
  return BadlyNamedConsumer;
};

describe("IntegrationEventConsumersExplorer", () => {
  let moduleRef: TestingModule | undefined;

  const compile = async (...providers: Provider[]): Promise<TestingModule> => {
    moduleRef = await Test.createTestingModule({
      imports: [MessagingModule],
      providers,
    }).compile();
    return moduleRef;
  };

  const boot = async (
    ...providers: Provider[]
  ): Promise<IntegrationEventSubscriptions> => {
    const compiled = await compile(...providers);
    await compiled.init();
    return compiled.get(IntegrationEventSubscriptions);
  };

  const bootError = async (...providers: Provider[]): Promise<string> => {
    const error: unknown = await boot(...providers).then(
      () => undefined,
      (reason: unknown) => reason
    );
    expect(error).toBeInstanceOf(InvalidEventConsumerError);
    return (error as InvalidEventConsumerError).message;
  };

  afterEach(async () => {
    await moduleRef?.close().catch(() => undefined);
    moduleRef = undefined;
  });

  describe("registry", () => {
    it("lists a consumer in both events it handles", async () => {
      const subscriptions = await boot(
        WidgetRecorderConsumer,
        OnWidgetCreatedSubscriber
      );
      const consumersOf = (eventName: string) =>
        subscriptions.consumersOf(eventName).map(({ consumer }) => consumer);

      expect(consumersOf(CREATED).toSorted()).toEqual([
        "example.on-widget-created-subscriber",
        "example.widget-recorder",
      ]);
      expect(consumersOf(RENAMED)).toEqual(["example.widget-recorder"]);
      expect(subscriptions.consumerNames().toSorted()).toEqual([
        "example.on-widget-created-subscriber",
        "example.widget-recorder",
      ]);
    });

    it("orders by aggregateId, or by orderingKey when there is one", async () => {
      const subscriptions = await boot(WidgetRecorderConsumer);
      const envelope = buildIntegrationEventEnvelope({
        organizationId: fakeUuidV7(),
        title: "Widget",
      });
      const keyOf = (eventName: string) =>
        subscriptions.consumersOf(eventName)[0]?.orderingKeyOf(envelope);

      expect(keyOf(CREATED)).toBe(envelope.aggregateId);
      expect(keyOf(RENAMED)).toBe(envelope.payload.organizationId);
    });

    it("runs the right method of the instance, with the contract at hand", async () => {
      const subscriptions = await boot(WidgetRecorderConsumer);
      const handler = subscriptions.handlerFor(
        "example.widget-recorder",
        RENAMED
      );
      const event = buildIntegrationEventEnvelope({}, { eventName: RENAMED });
      const delivery = {
        attempt: 1,
        consumer: "example.widget-recorder",
        orderingKey: "key",
      };

      const result = await handler?.handle(event, delivery);

      expect(result?.isRight()).toBe(true);
      expect(handler?.contract).toBe(widgetRenamedV1);
      expect(moduleRef?.get(WidgetRecorderConsumer).handled).toEqual([
        { delivery, eventId: event.eventId, method: "onRenamed" },
      ]);
    });

    it("answers empty for an unknown event or consumer", async () => {
      const subscriptions = await boot(OnWidgetCreatedSubscriber);

      expect(subscriptions.consumersOf(RENAMED)).toEqual([]);
      expect(
        subscriptions.handlerFor(
          "example.on-widget-created-subscriber",
          RENAMED
        )
      ).toBeUndefined();
      expect(
        subscriptions.handlerFor("example.unknown", CREATED)
      ).toBeUndefined();
    });

    it("registers once an instance reachable by two tokens", async () => {
      const subscriptions = await boot(WidgetRecorderConsumer, {
        provide: "ALIAS",
        useExisting: WidgetRecorderConsumer,
      });

      expect(subscriptions.consumerNames()).toEqual([
        "example.widget-recorder",
      ]);
    });

    it("throws when read before the discovery", async () => {
      const compiled = await compile(WidgetRecorderConsumer);
      const subscriptions = compiled.get(IntegrationEventSubscriptions);

      expect(() => subscriptions.consumersOf(CREATED)).toThrow(
        SubscriptionsNotReadyError
      );
      expect(() => subscriptions.consumerNames()).toThrow(
        SubscriptionsNotReadyError
      );
      expect(() => subscriptions.handlerFor("a.b", CREATED)).toThrow(
        SubscriptionsNotReadyError
      );
    });
  });

  describe("boot validation", () => {
    it.each([
      "overview-projector",
      "Example.overview",
      "example.OverviewProjector",
      "example.overview_projector",
      "example.a.b",
    ])("rejects the name %s", async (name) => {
      const message = await bootError(consumerNamed(name));

      expect(message).toContain("BadlyNamedConsumer");
      expect(message).toContain(`"${name}"`);
      expect(message).toContain("needs a migration");
    });

    it("rejects a duplicate name, citing both classes", async () => {
      const message = await bootError(
        OnWidgetCreatedSubscriber,
        SameNameSubscriber
      );

      expect(message).toContain("OnWidgetCreatedSubscriber");
      expect(message).toContain("SameNameSubscriber");
      expect(message).toContain("needs a migration");
    });

    it("rejects two handlers of the same event", async () => {
      const message = await bootError(SameEventTwice);

      expect(message).toContain("SameEventTwice");
      expect(message).toContain("first and second");
      expect(message).toContain(CREATED);
    });

    it("rejects a handler in a class without @IntegrationEventConsumer", async () => {
      const message = await bootError(NotAConsumer);

      expect(message).toContain("NotAConsumer");
      expect(message).toContain("no @IntegrationEventConsumer");
    });

    it("rejects a consumer without handlers", async () => {
      const message = await bootError(NoHandlers);

      expect(message).toContain("NoHandlers");
      expect(message).toContain("no @OnIntegrationEvent");
    });

    it.each<[string, Provider[]]>([
      ["RequestScopedConsumer", [RequestScopedConsumer]],
      ["TransientConsumer", [TransientConsumer]],
      [
        "RequestDependentConsumer",
        [
          RequestDependentConsumer,
          {
            provide: REQUEST_VALUE,
            scope: Scope.REQUEST,
            useFactory: () => "value",
          },
        ],
      ],
    ])("rejects %s, which is not a singleton", async (className, providers) => {
      const message = await bootError(...providers);

      expect(message).toContain(className);
      expect(message).toContain("must be a singleton");
    });
  });
});
