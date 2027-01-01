import type { Either } from "@/shared/core/logic/either";
import type {
  ExternalSubscriptionNotFoundError,
  InvalidWebhookSignatureError,
  PaymentRejectedError,
  UnsupportedCurrencyError,
} from "./payment.errors";
import type {
  PaymentBillingInterval,
  PaymentCurrency,
  PaymentProvider,
} from "./payment.types";
import type { NormalizedPaymentWebhookEvent } from "./payment-webhook-event";

interface IdempotentInput {
  /** Created by the use case: the same one in every attempt of an operation. */
  readonly idempotencyKey: string;
}

export interface CreateCheckoutSessionInput extends IdempotentInput {
  /** Price of one unit in each `billingInterval`. */
  readonly amountCents: number;
  readonly billingInterval: PaymentBillingInterval;
  readonly cancelUrl: string;
  readonly currency: PaymentCurrency;
  /** Text the customer sees at the checkout. */
  readonly description: string;
  /** `null` for a provider without a price catalog. */
  readonly externalPriceId: string | null;
  readonly organizationId: string;
  readonly planCode: string;
  readonly quantity: number;
  readonly successUrl: string;
}

export interface CheckoutSession {
  readonly checkoutUrl: string;
  readonly sessionId: string;
}

export interface UpdateSubscriptionPlanInput extends IdempotentInput {
  readonly externalSubscriptionId: string;
  /** Price of one unit in each `newBillingInterval`. */
  readonly newAmountCents: number;
  readonly newBillingInterval: PaymentBillingInterval;
  /** `null` for a provider without a price catalog. */
  readonly newExternalPriceId: string | null;
  readonly newPlanCode: string;
  /** Not used by Stripe, which computes it, nor by Asaas, which has none. */
  readonly prorationAmountCents?: number;
  readonly quantity: number;
}

export interface CancelSubscriptionInput extends IdempotentInput {
  readonly externalSubscriptionId: string;
  /**
   * `false` keeps it active until the end of the paid period. Asaas only stops
   * the charges: the billing cancels it for real at that date (ADR-0043).
   */
  readonly immediately: boolean;
}

export interface ReactivateSubscriptionInput extends IdempotentInput {
  readonly externalSubscriptionId: string;
}

export interface VerifyWebhookInput {
  /** The body as received: parsing it first breaks the signature. */
  readonly rawBody: Buffer;
  /** Empty when the request came without the header. */
  readonly signatureHeader: string;
}

/**
 * Recurring payments of one provider (ADR-0043). Business failures are a
 * `Left`; a transient one is thrown and answers `503` (ADR-0035).
 */
export abstract class PaymentGateway {
  abstract readonly provider: PaymentProvider;

  /** The subscription only exists after the customer pays at `checkoutUrl`. */
  abstract createCheckoutSession(
    input: CreateCheckoutSessionInput,
    signal?: AbortSignal
  ): Promise<
    Either<UnsupportedCurrencyError | PaymentRejectedError, CheckoutSession>
  >;

  abstract updateSubscriptionPlan(
    input: UpdateSubscriptionPlanInput,
    signal?: AbortSignal
  ): Promise<
    Either<ExternalSubscriptionNotFoundError | PaymentRejectedError, void>
  >;

  /** Canceling a subscription that is already canceled is a success. */
  abstract cancelSubscription(
    input: CancelSubscriptionInput,
    signal?: AbortSignal
  ): Promise<
    Either<ExternalSubscriptionNotFoundError | PaymentRejectedError, void>
  >;

  /** Undoes a scheduled cancellation; one already canceled is rejected. */
  abstract reactivateSubscription(
    input: ReactivateSubscriptionInput,
    signal?: AbortSignal
  ): Promise<
    Either<ExternalSubscriptionNotFoundError | PaymentRejectedError, void>
  >;

  /** Local check, with no call to the provider. */
  abstract verifyAndParseWebhook(
    input: VerifyWebhookInput
  ): Promise<
    Either<InvalidWebhookSignatureError, NormalizedPaymentWebhookEvent>
  >;
}
