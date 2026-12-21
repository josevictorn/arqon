import { SetMetadata } from "@nestjs/common";
import type { ResilienceOverrides } from "./resilience-options";

export const RESILIENT_METADATA = Symbol("RESILIENT_METADATA");

export interface ResilientMetadata {
  readonly integration: string;
  readonly overrides?: ResilienceOverrides;
}

/**
 * A method that does I/O against a provider: its **last** parameter is
 * `signal?: AbortSignal`, which the policy fills with the signal of the
 * attempt (aborted by the timeout). Pass it on to the HTTP client/SDK.
 */
export type SignalAwareMethod<Args extends unknown[], Result> = (
  ...args: [...Args, signal?: AbortSignal]
) => Promise<Result>;

/**
 * Protects an adapter method with the policy of `integration`
 * (`<domain>.<provider>`, ADR-0005): Bulkhead → Circuit Breaker → Retry →
 * Timeout, shared by every method with the same `integration`. Overrides must
 * be the same on all of them.
 *
 * The decorator only stores metadata; `ResilientMethodsExplorer` wraps the
 * method of the singleton instance at boot. So `new Adapter(...)` in a unit
 * test runs the raw method, and the policy is tested through
 * `ResilienceRegistry`.
 *
 * The signal goes at the position of the last declared parameter
 * (`Function.length - 1`): no default values in the parameters of a
 * decorated method.
 *
 * @example
 * ```ts
 * @Resilient("payment.stripe")
 * async charge(input: ChargeInput, signal?: AbortSignal): Promise<Charge> {
 *   const response = await fetch(url, { signal, ... });
 *   ...
 * }
 * ```
 */
export const Resilient =
  (integration: string, overrides?: ResilienceOverrides) =>
  <Args extends unknown[], Result>(
    target: object,
    key: string | symbol,
    descriptor: TypedPropertyDescriptor<SignalAwareMethod<Args, Result>>
  ): void => {
    const metadata: ResilientMetadata =
      overrides === undefined ? { integration } : { integration, overrides };
    SetMetadata(RESILIENT_METADATA, metadata)(target, key, descriptor);
  };
