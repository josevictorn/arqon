import { Injectable, type OnModuleInit } from "@nestjs/common";
import { DiscoveryService, MetadataScanner, Reflector } from "@nestjs/core";
import {
  INTEGRATION_EVENT_CONSUMER_METADATA,
  type IntegrationEventConsumerMetadata,
} from "@/shared/application/messaging/integration-event-consumer.decorator";
import type { RegisteredEventHandler } from "@/shared/application/messaging/integration-event-subscriptions";
import {
  ON_INTEGRATION_EVENT_METADATA,
  type OnIntegrationEventMetadata,
} from "@/shared/application/messaging/on-integration-event.decorator";
import {
  IntegrationEventSubscriptionsRegistry,
  type RegisteredConsumerHandler,
} from "./integration-event-subscriptions.registry";
import { InvalidEventConsumerError } from "./invalid-event-consumer.error";

const CONSUMER_NAME_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9-]*$/u;
const PERSISTED_NAME_NOTE =
  "The name is persisted in event_deliveries.consumer: renaming a consumer that is already in production needs a migration (ADR-0039).";

type ProviderWrapper = ReturnType<DiscoveryService["getProviders"]>[number];

interface DecoratedMethod extends OnIntegrationEventMetadata {
  readonly method: RegisteredEventHandler["handle"];
  readonly methodName: string;
}

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

const isSingleton = (wrapper: ProviderWrapper): boolean =>
  wrapper.isDependencyTreeStatic() && !wrapper.isTransient;

/** A provider that is not a singleton has no usable instance: read its class. */
const prototypeOf = (wrapper: ProviderWrapper): object | undefined => {
  const instance: unknown = wrapper.instance;
  const prototype: unknown =
    isSingleton(wrapper) && isObject(instance)
      ? Object.getPrototypeOf(instance)
      : wrapper.metatype?.prototype;
  return isObject(prototype) ? prototype : undefined;
};

/**
 * Finds every `@IntegrationEventConsumer` at boot, validates it and publishes
 * the `IntegrationEventSubscriptions` (T4.10a). It only registers: unlike the
 * `ResilientMethodsExplorer`, it never changes an instance.
 */
@Injectable()
export class IntegrationEventConsumersExplorer implements OnModuleInit {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly reflector: Reflector,
    private readonly registry: IntegrationEventSubscriptionsRegistry
  ) {}

  /** @throws InvalidEventConsumerError for the first invalid consumer. */
  onModuleInit(): void {
    const consumers = new Map<string, Map<string, RegisteredConsumerHandler>>();
    const classNames = new Map<string, string>();
    // An instance reachable by two tokens (`useExisting`) is one consumer.
    const seen = new Set<unknown>();

    for (const wrapper of this.discovery.getProviders()) {
      const prototype = prototypeOf(wrapper);
      if (prototype === undefined || seen.has(wrapper.instance)) {
        continue;
      }
      if (isObject(wrapper.instance)) {
        seen.add(wrapper.instance);
      }
      const className = prototype.constructor.name;
      const methods = this.decoratedMethodsOf(prototype);
      const name = this.consumerNameOf(prototype, className, methods);
      if (name === undefined) {
        continue;
      }
      if (!isSingleton(wrapper)) {
        throw new InvalidEventConsumerError(
          className,
          "a consumer must be a singleton, and this provider is request-scoped or transient (itself or through a dependency)."
        );
      }
      const owner = classNames.get(name);
      if (owner !== undefined) {
        throw new InvalidEventConsumerError(
          className,
          `the name "${name}" is already used by ${owner}. Use a unique name, and list each consumer in the providers of one module only. ${PERSISTED_NAME_NOTE}`
        );
      }
      classNames.set(name, className);
      consumers.set(
        name,
        this.handlersOf(wrapper.instance, className, methods)
      );
    }
    this.registry.publish(consumers);
  }

  /** `undefined` for a provider that is not a consumer. */
  private consumerNameOf(
    prototype: object,
    className: string,
    methods: readonly DecoratedMethod[]
  ): string | undefined {
    const metadata = this.reflector.get<
      IntegrationEventConsumerMetadata | undefined
    >(INTEGRATION_EVENT_CONSUMER_METADATA, prototype.constructor);
    const [first] = methods;
    if (metadata === undefined) {
      if (first !== undefined) {
        throw new InvalidEventConsumerError(
          className,
          `${first.methodName} has @OnIntegrationEvent, but the class has no @IntegrationEventConsumer({ name }).`
        );
      }
      return;
    }
    if (!CONSUMER_NAME_PATTERN.test(metadata.name)) {
      throw new InvalidEventConsumerError(
        className,
        `the name "${metadata.name}" must follow <ctx>.<kebab-name>, e.g. "billing.overview-projector". ${PERSISTED_NAME_NOTE}`
      );
    }
    if (first === undefined) {
      throw new InvalidEventConsumerError(
        className,
        "it has no @OnIntegrationEvent method."
      );
    }
    return metadata.name;
  }

  private decoratedMethodsOf(prototype: object): DecoratedMethod[] {
    const methods: DecoratedMethod[] = [];
    for (const methodName of this.scanner.getAllMethodNames(prototype)) {
      const method: unknown = Reflect.get(prototype, methodName);
      if (typeof method !== "function") {
        continue;
      }
      const metadata = this.reflector.get<
        OnIntegrationEventMetadata | undefined
      >(ON_INTEGRATION_EVENT_METADATA, method);
      if (metadata !== undefined) {
        methods.push({
          ...metadata,
          method: method as DecoratedMethod["method"],
          methodName,
        });
      }
    }
    return methods;
  }

  private handlersOf(
    instance: unknown,
    className: string,
    methods: readonly DecoratedMethod[]
  ): Map<string, RegisteredConsumerHandler> {
    const handlers = new Map<string, RegisteredConsumerHandler>();
    const methodNames = new Map<string, string>();
    for (const { contract, method, methodName, orderingKey } of methods) {
      const { eventName } = contract;
      const other = methodNames.get(eventName);
      if (other !== undefined) {
        throw new InvalidEventConsumerError(
          className,
          `${other} and ${methodName} handle the same event "${eventName}". Keep one handler per event in each consumer.`
        );
      }
      methodNames.set(eventName, methodName);
      handlers.set(eventName, {
        contract,
        handle: (event, delivery) => method.call(instance, event, delivery),
        orderingKeyOf: orderingKey,
      });
    }
    return handlers;
  }
}
