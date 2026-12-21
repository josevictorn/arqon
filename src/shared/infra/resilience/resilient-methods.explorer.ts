import { Injectable, type OnModuleInit } from "@nestjs/common";
import { DiscoveryService, MetadataScanner, Reflector } from "@nestjs/core";
import { ResilienceRegistry } from "./resilience.registry";
import {
  RESILIENT_METADATA,
  type ResilientMetadata,
} from "./resilient.decorator";

type AsyncMethod = (...args: unknown[]) => Promise<unknown>;

/** Thrown at boot by a `@Resilient` method with no parameter for the signal. */
export class ResilientSignatureError extends Error {
  constructor(className: string, methodName: string) {
    super(
      `@Resilient method ${className}.${methodName} must declare "signal?: AbortSignal" as its last parameter (no default values).`
    );
    this.name = "ResilientSignatureError";
  }
}

/**
 * Replaces `methodName` of `instance` by a call through the policy of
 * `metadata.integration`. The signal of the attempt goes at the position of
 * the last declared parameter; a signal the caller passed there is combined
 * with it, so either one cancels the request.
 */
export const bindResilientMethod = (
  instance: object,
  methodName: string,
  method: AsyncMethod,
  metadata: ResilientMetadata,
  registry: ResilienceRegistry
): void => {
  const signalIndex = method.length - 1;
  if (signalIndex < 0) {
    throw new ResilientSignatureError(instance.constructor.name, methodName);
  }
  const policy = registry.get(metadata.integration, metadata.overrides);
  const resilient: AsyncMethod = (...args) =>
    policy.execute(methodName, (signal) => {
      const callerSignal = args[signalIndex];
      const callArgs = Array.from({ length: signalIndex }, (_, i) => args[i]);
      callArgs.push(
        callerSignal instanceof AbortSignal
          ? AbortSignal.any([signal, callerSignal])
          : signal
      );
      return method.apply(instance, callArgs);
    });
  Object.defineProperty(instance, methodName, {
    configurable: true,
    value: resilient,
    writable: true,
  });
};

/**
 * Finds every `@Resilient` method of the singleton providers at boot and
 * binds it to its policy (T3.10). An instance reachable by two tokens
 * (`useExisting`) is wrapped once. Request-scoped providers are not supported:
 * an adapter is a singleton.
 */
@Injectable()
export class ResilientMethodsExplorer implements OnModuleInit {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly reflector: Reflector,
    private readonly registry: ResilienceRegistry
  ) {}

  onModuleInit(): void {
    const bound = new WeakSet<object>();
    for (const wrapper of this.discovery.getProviders()) {
      const instance: unknown = wrapper.instance;
      if (
        !wrapper.isDependencyTreeStatic() ||
        typeof instance !== "object" ||
        instance === null ||
        bound.has(instance)
      ) {
        continue;
      }
      bound.add(instance);
      this.bindMethodsOf(instance);
    }
  }

  private bindMethodsOf(instance: object): void {
    const prototype: unknown = Object.getPrototypeOf(instance);
    if (typeof prototype !== "object" || prototype === null) {
      return;
    }
    for (const methodName of this.scanner.getAllMethodNames(prototype)) {
      const method: unknown = Reflect.get(prototype, methodName);
      if (typeof method !== "function") {
        continue;
      }
      const metadata = this.reflector.get<ResilientMetadata | undefined>(
        RESILIENT_METADATA,
        method
      );
      if (metadata !== undefined) {
        bindResilientMethod(
          instance,
          methodName,
          method as AsyncMethod,
          metadata,
          this.registry
        );
      }
    }
  }
}
