import { Injectable } from "@nestjs/common";
import Stripe from "stripe";
import {
  ExternalSubscriptionNotFoundError,
  InvalidWebhookSignatureError,
  PaymentConfigurationError,
  PaymentRejectedError,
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
import type { NormalizedPaymentWebhookEvent } from "@/integrations/payment/contracts/payment-webhook-event";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import { type Either, left, right } from "@/shared/core/logic/either";
import { EnvService } from "@/shared/infra/config/env.service";
import { Resilient } from "@/shared/infra/resilience/resilient.decorator";
import { StripeAclMapper } from "./stripe-acl.mapper";

type ChangeResult = Either<
  ExternalSubscriptionNotFoundError | PaymentRejectedError,
  void
>;

/** The SDK takes no `AbortSignal`: this `fetch` adds the one of the attempt. */
const fetchWith =
  (signal: AbortSignal | undefined): typeof fetch =>
  (url, init) => {
    const signals = [init?.signal, signal].filter(
      (item) => item instanceof AbortSignal
    );
    return fetch(url, { ...init, signal: AbortSignal.any(signals) });
  };

const priceOf = (externalPriceId: string | null, planCode: string): string => {
  if (externalPriceId === null) {
    throw new PaymentConfigurationError(
      `The plan "${planCode}" has no Stripe price.`
    );
  }
  return externalPriceId;
};

/** `PaymentGateway` over the Stripe SDK (T5.04b, ADR-0043). */
@Injectable()
export class StripePaymentAdapter extends PaymentGateway {
  readonly provider = "stripe";

  constructor(
    private readonly env: EnvService,
    private readonly logContext: LogContextPort
  ) {
    super();
  }

  @Resilient("payment.stripe")
  async createCheckoutSession(
    input: CreateCheckoutSessionInput,
    signal?: AbortSignal
  ): Promise<Either<PaymentRejectedError, CheckoutSession>> {
    const price = priceOf(input.externalPriceId, input.planCode);
    const { organizationId, planCode } = input;
    try {
      const session = await this.createClient(signal).checkout.sessions.create(
        {
          cancel_url: input.cancelUrl,
          client_reference_id: organizationId,
          currency: input.currency.toLowerCase(),
          line_items: [{ price, quantity: input.quantity }],
          mode: "subscription",
          subscription_data: {
            description: input.description,
            metadata: StripeAclMapper.toMetadata({ organizationId, planCode }),
          },
          success_url: input.successUrl,
        },
        { idempotencyKey: input.idempotencyKey }
      );
      return right(StripeAclMapper.toCheckoutSession(session));
    } catch (error) {
      return left(this.toRejection(error, signal));
    }
  }

  /**
   * Charges the difference now; if the payment fails, the plan stays as it was
   * (ADR-0043). Stripe computes the proration: `prorationAmountCents` is not
   * used.
   */
  @Resilient("payment.stripe")
  async updateSubscriptionPlan(
    input: UpdateSubscriptionPlanInput,
    signal?: AbortSignal
  ): Promise<ChangeResult> {
    const price = priceOf(input.newExternalPriceId, input.newPlanCode);
    return await this.change(
      input.externalSubscriptionId,
      signal,
      async (stripe, subscription) => {
        if (StripeAclMapper.isEnded(subscription)) {
          return left(new PaymentRejectedError());
        }
        const [item] = subscription.items.data;
        if (item === undefined) {
          throw new Error("Stripe answered a subscription without items.");
        }
        await stripe.subscriptions.update(
          subscription.id,
          {
            items: [{ id: item.id, price, quantity: input.quantity }],
            // Stripe merges it: `organizationId` is kept.
            metadata: StripeAclMapper.toMetadata({
              planCode: input.newPlanCode,
            }),
            payment_behavior: "error_if_incomplete",
            proration_behavior: "always_invoice",
          },
          { idempotencyKey: input.idempotencyKey }
        );
        return right(undefined);
      }
    );
  }

  @Resilient("payment.stripe")
  async cancelSubscription(
    input: CancelSubscriptionInput,
    signal?: AbortSignal
  ): Promise<ChangeResult> {
    const { idempotencyKey } = input;
    return await this.change(
      input.externalSubscriptionId,
      signal,
      async (stripe, subscription) => {
        // Stripe has no idempotency for a `DELETE`: this check makes an
        // attempt after one that worked a success.
        if (StripeAclMapper.isEnded(subscription)) {
          return right(undefined);
        }
        if (input.immediately) {
          await this.cancelNow(stripe, subscription.id, idempotencyKey);
        } else {
          await stripe.subscriptions.update(
            subscription.id,
            { cancel_at_period_end: true },
            { idempotencyKey }
          );
        }
        return right(undefined);
      }
    );
  }

  @Resilient("payment.stripe")
  async reactivateSubscription(
    input: ReactivateSubscriptionInput,
    signal?: AbortSignal
  ): Promise<ChangeResult> {
    return await this.change(
      input.externalSubscriptionId,
      signal,
      async (stripe, subscription) => {
        if (StripeAclMapper.isEnded(subscription)) {
          return left(new PaymentRejectedError());
        }
        await stripe.subscriptions.update(
          subscription.id,
          { cancel_at_period_end: false },
          { idempotencyKey: input.idempotencyKey }
        );
        return right(undefined);
      }
    );
  }

  /** Computed locally, with no request: not `@Resilient`. */
  async verifyAndParseWebhook(
    input: VerifyWebhookInput
  ): Promise<
    Either<InvalidWebhookSignatureError, NormalizedPaymentWebhookEvent>
  > {
    try {
      const event = await Stripe.webhooks.constructEventAsync(
        input.rawBody,
        input.signatureHeader,
        this.credential("STRIPE_WEBHOOK_SECRET")
      );
      return right(StripeAclMapper.toWebhookEvent(event));
    } catch (error) {
      if (error instanceof Stripe.errors.StripeSignatureVerificationError) {
        return left(new InvalidWebhookSignatureError());
      }
      throw error;
    }
  }

  /** Reads the subscription, then runs `apply` on it. */
  private async change(
    externalSubscriptionId: string,
    signal: AbortSignal | undefined,
    apply: (
      stripe: Stripe,
      subscription: Stripe.Subscription
    ) => Promise<ChangeResult>
  ): Promise<ChangeResult> {
    try {
      const stripe = this.createClient(signal);
      const subscription = await stripe.subscriptions.retrieve(
        externalSubscriptionId
      );
      return await apply(stripe, subscription);
    } catch (error) {
      return left(
        StripeAclMapper.isNotFound(error)
          ? new ExternalSubscriptionNotFoundError()
          : this.toRejection(error, signal)
      );
    }
  }

  private async cancelNow(
    stripe: Stripe,
    subscriptionId: string,
    idempotencyKey: string
  ): Promise<void> {
    try {
      await stripe.subscriptions.cancel(subscriptionId, {}, { idempotencyKey });
    } catch (error) {
      // Canceled since it was read, such as by an attempt that timed out.
      if (!StripeAclMapper.isNotFound(error)) {
        throw error;
      }
    }
  }

  /** The `Left` of a refused operation; throws for any other failure. */
  private toRejection(
    error: unknown,
    signal: AbortSignal | undefined
  ): PaymentRejectedError {
    // The SDK reports an abort as a timeout; retrying it would be wrong.
    signal?.throwIfAborted();
    if (StripeAclMapper.isRejection(error)) {
      // The caller only sees a refusal: the cause goes to the canonical line.
      this.logContext.set(StripeAclMapper.toRejectionLog(error));
      return new PaymentRejectedError();
    }
    throw StripeAclMapper.toException(error);
  }

  /** One client per attempt, because its `fetch` carries the signal. */
  private createClient(signal: AbortSignal | undefined): Stripe {
    return new Stripe(this.credential("STRIPE_SECRET_KEY"), {
      apiVersion: "2026-12-16.endive",
      httpClient: Stripe.createFetchHttpClient(fetchWith(signal)),
      // Only `@Resilient` retries (ADR-0005).
      maxNetworkRetries: 0,
      telemetry: false,
    });
  }

  private credential(
    key: "STRIPE_SECRET_KEY" | "STRIPE_WEBHOOK_SECRET"
  ): string {
    const value = this.env.get(key);
    if (value === undefined) {
      throw new PaymentConfigurationError(`${key} is not set.`);
    }
    return value;
  }
}
