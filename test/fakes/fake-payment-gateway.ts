import { createHmac, randomBytes } from "node:crypto";
import {
  ExternalSubscriptionNotFoundError,
  InvalidWebhookSignatureError,
  PaymentRejectedError,
  UnsupportedCurrencyError,
} from "@/integrations/payment/contracts/payment.errors";
import {
  type CancelSubscriptionInput,
  type CheckoutSession,
  type CreateCheckoutSessionInput,
  PaymentGateway,
  type ReactivateSubscriptionInput,
  type UpdateSubscriptionPlanInput,
  type VerifyWebhookInput,
} from "@/integrations/payment/contracts/payment.gateway";
import type {
  PaymentBillingInterval,
  PaymentCurrency,
  PaymentProvider,
} from "@/integrations/payment/contracts/payment.types";
import type { NormalizedPaymentWebhookEvent } from "@/integrations/payment/contracts/payment-webhook-event";
import type { DomainError } from "@/shared/core/errors/domain-error";
import { type Either, left, right } from "@/shared/core/logic/either";

const CHECKOUT_URL = "https://payment.test/checkout";

export type FakePaymentOperation =
  | "cancelSubscription"
  | "createCheckoutSession"
  | "reactivateSubscription"
  | "updateSubscriptionPlan";

export interface FakePaymentSubscription {
  readonly amountCents: number;
  readonly billingInterval: PaymentBillingInterval;
  readonly cancelAtPeriodEnd: boolean;
  readonly currency: PaymentCurrency;
  readonly externalCustomerId: string;
  readonly externalPriceId: string | null;
  readonly externalSubscriptionId: string;
  readonly organizationId: string;
  readonly planCode: string;
  readonly quantity: number;
  readonly status: "ACTIVE" | "CANCELED";
}

export interface FakePaymentGatewayOptions {
  readonly currencies?: readonly PaymentCurrency[];
  readonly provider?: PaymentProvider;
}

interface StoredResult {
  readonly request: string;
  readonly value: unknown;
}

type ChangeError = ExternalSubscriptionNotFoundError | PaymentRejectedError;

/**
 * `PaymentGateway` in memory (T5.04a). `completeCheckout` plays the customer
 * who pays and `signWebhook` plays the provider. Behaviour proved by
 * `test/contracts/payment-gateway.contract.ts`.
 */
export class FakePaymentGateway extends PaymentGateway {
  readonly provider: PaymentProvider;
  /** Checkouts created, in order; a repeated `idempotencyKey` adds none. */
  readonly checkouts: (CheckoutSession & CreateCheckoutSessionInput)[] = [];
  private readonly currencies: readonly PaymentCurrency[];
  private readonly failures = new Map<
    FakePaymentOperation,
    (DomainError | Error)[]
  >();
  private readonly results = new Map<string, StoredResult>();
  private readonly subscriptions = new Map<string, FakePaymentSubscription>();
  private readonly webhookKey = randomBytes(32);
  private readonly webhooks = new Map<string, NormalizedPaymentWebhookEvent>();

  constructor(options: FakePaymentGatewayOptions = {}) {
    super();
    this.provider = options.provider ?? "stripe";
    this.currencies = options.currencies ?? ["BRL", "USD"];
  }

  /**
   * The next call of the operation fails: a `DomainError` comes back as `Left`
   * and an `Error` (such as `TransientIntegrationError`) is thrown. Calls of
   * this method queue up.
   */
  failNext(
    operation: FakePaymentOperation,
    failure: DomainError | Error
  ): void {
    const queue = this.failures.get(operation) ?? [];
    this.failures.set(operation, [...queue, failure]);
  }

  /** The customer paid: the subscription starts. Twice gives the same one. */
  completeCheckout(sessionId: string): FakePaymentSubscription {
    const checkout = this.checkouts.find(
      (item) => item.sessionId === sessionId
    );
    if (checkout === undefined) {
      throw new Error(`Unknown checkout session: ${sessionId}`);
    }
    const externalSubscriptionId = `subscription-of-${sessionId}`;
    const existing = this.subscriptions.get(externalSubscriptionId);
    if (existing !== undefined) {
      return existing;
    }
    const subscription: FakePaymentSubscription = {
      amountCents: checkout.amountCents,
      billingInterval: checkout.billingInterval,
      cancelAtPeriodEnd: false,
      currency: checkout.currency,
      externalCustomerId: `customer-of-${sessionId}`,
      externalPriceId: checkout.externalPriceId,
      externalSubscriptionId,
      organizationId: checkout.organizationId,
      planCode: checkout.planCode,
      quantity: checkout.quantity,
      status: "ACTIVE",
    };
    this.subscriptions.set(externalSubscriptionId, subscription);
    return subscription;
  }

  /** Current state of a subscription at the provider. */
  subscription(
    externalSubscriptionId: string
  ): FakePaymentSubscription | undefined {
    return this.subscriptions.get(externalSubscriptionId);
  }

  /** A webhook that only this instance accepts. */
  signWebhook(event: NormalizedPaymentWebhookEvent): VerifyWebhookInput {
    const rawBody = Buffer.from(JSON.stringify(event));
    const signatureHeader = this.signatureOf(rawBody);
    this.webhooks.set(signatureHeader, event);
    return { rawBody, signatureHeader };
  }

  createCheckoutSession(
    input: CreateCheckoutSessionInput
  ): Promise<
    Either<UnsupportedCurrencyError | PaymentRejectedError, CheckoutSession>
  > {
    return this.run("createCheckoutSession", input, () => {
      if (!this.currencies.includes(input.currency)) {
        return left(
          new UnsupportedCurrencyError(this.provider, input.currency)
        );
      }
      const sessionId = `${this.provider}-session-${this.checkouts.length + 1}`;
      const session = {
        checkoutUrl: `${CHECKOUT_URL}/${sessionId}`,
        sessionId,
      };
      this.checkouts.push({ ...input, ...session });
      return right(session);
    });
  }

  updateSubscriptionPlan(
    input: UpdateSubscriptionPlanInput
  ): Promise<Either<ChangeError, void>> {
    return this.change("updateSubscriptionPlan", input, {
      amountCents: input.newAmountCents,
      billingInterval: input.newBillingInterval,
      externalPriceId: input.newExternalPriceId,
      planCode: input.newPlanCode,
      quantity: input.quantity,
    });
  }

  cancelSubscription(
    input: CancelSubscriptionInput
  ): Promise<Either<ChangeError, void>> {
    return this.change(
      "cancelSubscription",
      input,
      input.immediately
        ? { cancelAtPeriodEnd: false, status: "CANCELED" }
        : { cancelAtPeriodEnd: true }
    );
  }

  reactivateSubscription(
    input: ReactivateSubscriptionInput
  ): Promise<Either<ChangeError, void>> {
    return this.change("reactivateSubscription", input, {
      cancelAtPeriodEnd: false,
    });
  }

  verifyAndParseWebhook(
    input: VerifyWebhookInput
  ): Promise<
    Either<InvalidWebhookSignatureError, NormalizedPaymentWebhookEvent>
  > {
    const event =
      input.signatureHeader === this.signatureOf(input.rawBody)
        ? this.webhooks.get(input.signatureHeader)
        : undefined;
    return Promise.resolve(
      event === undefined
        ? left(new InvalidWebhookSignatureError())
        : right(event)
    );
  }

  private signatureOf(rawBody: Buffer): string {
    return createHmac("sha256", this.webhookKey).update(rawBody).digest("hex");
  }

  private change(
    operation: FakePaymentOperation,
    input: {
      readonly externalSubscriptionId: string;
      readonly idempotencyKey: string;
    },
    changes: Partial<FakePaymentSubscription>
  ): Promise<Either<ChangeError, void>> {
    return this.run<ChangeError, void>(operation, input, () => {
      const current = this.subscriptions.get(input.externalSubscriptionId);
      if (current === undefined) {
        return left(new ExternalSubscriptionNotFoundError());
      }
      if (current.status === "CANCELED") {
        return operation === "cancelSubscription"
          ? right(undefined)
          : left(new PaymentRejectedError());
      }
      this.subscriptions.set(input.externalSubscriptionId, {
        ...current,
        ...changes,
      });
      return right(undefined);
    });
  }

  /**
   * Like the providers, answers a repeated `idempotencyKey` with the first
   * result. Only a success is kept, so a failed call can be tried again.
   */
  private run<E extends DomainError, T>(
    operation: FakePaymentOperation,
    input: { readonly idempotencyKey: string },
    effect: () => Either<E, T>
  ): Promise<Either<E, T>> {
    const [failure, ...pending] = this.failures.get(operation) ?? [];
    if (failure !== undefined) {
      this.failures.set(operation, pending);
      return failure instanceof Error
        ? Promise.reject(failure)
        : Promise.resolve(left(failure as E));
    }
    const request = JSON.stringify([operation, input]);
    const stored = this.results.get(input.idempotencyKey);
    if (stored !== undefined) {
      return stored.request === request
        ? Promise.resolve(right(stored.value as T))
        : Promise.reject(
            new Error("The idempotencyKey was used by a different request.")
          );
    }
    const result = effect();
    if (result.isRight()) {
      this.results.set(input.idempotencyKey, { request, value: result.value });
    }
    return Promise.resolve(result);
  }
}
