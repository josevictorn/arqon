import { DomainError } from "@/shared/core/errors/domain-error";
import type { PaymentCurrency, PaymentProvider } from "./payment.types";

/** The webhook did not come from the provider, or its body was changed. */
export class InvalidWebhookSignatureError extends DomainError {
  constructor() {
    super({
      code: "BILLING.INVALID_WEBHOOK_SIGNATURE",
      httpStatus: 401,
      i18nKey: "errors.billing.invalid_webhook_signature",
    });
  }
}

/** The provider does not charge in this currency. */
export class UnsupportedCurrencyError extends DomainError {
  constructor(provider: PaymentProvider, currency: PaymentCurrency) {
    super({
      args: { currency, provider },
      code: "BILLING.UNSUPPORTED_CURRENCY",
      httpStatus: 422,
      i18nKey: "errors.billing.unsupported_currency",
    });
  }
}

/** The provider refused the operation for good (declined card, invalid data). */
export class PaymentRejectedError extends DomainError {
  constructor() {
    super({
      code: "BILLING.PAYMENT_REJECTED",
      httpStatus: 422,
      i18nKey: "errors.billing.payment_rejected",
    });
  }
}

/** The provider does not know the subscription. */
export class ExternalSubscriptionNotFoundError extends DomainError {
  constructor() {
    super({
      code: "BILLING.EXTERNAL_SUBSCRIPTION_NOT_FOUND",
      httpStatus: 404,
      i18nKey: "errors.billing.external_subscription_not_found",
    });
  }
}

/** Returned by the `PaymentGatewayFactory`, never by a gateway. */
export class PaymentProviderNotConfiguredError extends DomainError {
  constructor(provider: PaymentProvider) {
    super({
      args: { provider },
      code: "BILLING.PAYMENT_PROVIDER_NOT_CONFIGURED",
      httpStatus: 422,
      i18nKey: "errors.billing.payment_provider_not_configured",
    });
  }
}

/**
 * The integration is set up wrong: refused credentials, a plan without its
 * price in the provider, webhooks in another API version... Not a business
 * failure, so it is not a `DomainError` and answers `500` (ADR-0043).
 */
export class PaymentConfigurationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PaymentConfigurationError";
  }
}
