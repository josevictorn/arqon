import { Inject, Injectable } from "@nestjs/common";
import type pino from "pino";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { ResilienceMetrics } from "./resilience.metrics";
import {
  assertIntegrationKey,
  type ResilienceOverrides,
  resolveResilienceOptions,
  sameResilienceOptions,
} from "./resilience-options";
import { ResiliencePolicy, type ResilientWork } from "./resilience-policy";

/** Thrown when one integration is asked for with two different settings. */
export class ConflictingResilienceOptionsError extends Error {
  constructor(integration: string) {
    super(
      `Integration "${integration}" already has a resilience policy with other overrides: declare the same overrides on every method.`
    );
    this.name = "ConflictingResilienceOptionsError";
  }
}

/**
 * One `ResiliencePolicy` per integration (`<domain>.<provider>`), created on
 * first use and kept for the life of the app, so every method of the same
 * integration shares one bulkhead and one circuit (ADR-0005). `@Resilient`
 * goes through it; code without the decorator calls `execute` directly.
 */
@Injectable()
export class ResilienceRegistry {
  private readonly policies = new Map<string, ResiliencePolicy>();

  constructor(
    private readonly metrics: ResilienceMetrics,
    @Inject(ROOT_LOGGER) private readonly logger: pino.Logger
  ) {}

  /**
   * The policy of `integration`, with the §6.2 defaults plus `overrides`.
   * Every caller of one integration must pass the same overrides.
   */
  get(integration: string, overrides?: ResilienceOverrides): ResiliencePolicy {
    const options = resolveResilienceOptions(overrides);
    const existing = this.policies.get(integration);
    if (existing !== undefined) {
      if (!sameResilienceOptions(existing.options, options)) {
        throw new ConflictingResilienceOptionsError(integration);
      }
      return existing;
    }
    assertIntegrationKey(integration);
    const policy = new ResiliencePolicy(
      integration,
      options,
      this.logger,
      this.metrics
    );
    this.policies.set(integration, policy);
    return policy;
  }

  execute<T>(
    integration: string,
    operation: string,
    work: ResilientWork<T>,
    overrides?: ResilienceOverrides
  ): Promise<T> {
    return this.get(integration, overrides).execute(operation, work);
  }
}
