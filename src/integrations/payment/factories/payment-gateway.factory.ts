import { Inject, Injectable } from "@nestjs/common";
import { PaymentProviderNotConfiguredError } from "@/integrations/payment/contracts/payment.errors";
import type { PaymentGateway } from "@/integrations/payment/contracts/payment.gateway";
import type { PaymentProvider } from "@/integrations/payment/contracts/payment.types";
import { type Either, left, right } from "@/shared/core/logic/either";
import { PAYMENT_PROVIDER_ENV } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";

/** Every adapter of the app (`PaymentGateway[]`), with credentials or not. */
export const PAYMENT_GATEWAYS = Symbol("PAYMENT_GATEWAYS");

/**
 * Gives the gateway of the provider asked for, and only that one: there is no
 * fallback to another provider (ADR-0005).
 */
@Injectable()
export class PaymentGatewayFactory {
  constructor(
    @Inject(PAYMENT_GATEWAYS)
    private readonly gateways: readonly PaymentGateway[],
    private readonly env: EnvService
  ) {}

  resolve(
    provider: PaymentProvider
  ): Either<PaymentProviderNotConfiguredError, PaymentGateway> {
    const gateway = this.gateways.find((item) => item.provider === provider);
    const hasCredentials = PAYMENT_PROVIDER_ENV[provider].every(
      (key) => this.env.get(key) !== undefined
    );
    return gateway !== undefined && hasCredentials
      ? right(gateway)
      : left(new PaymentProviderNotConfiguredError(provider));
  }
}
