import { beforeEach, describe, expect, it } from "vitest";
import {
  ExternalSubscriptionNotFoundError,
  InvalidWebhookSignatureError,
  PaymentRejectedError,
} from "@/integrations/payment/contracts/payment.errors";
import type {
  CreateCheckoutSessionInput,
  PaymentGateway,
  VerifyWebhookInput,
} from "@/integrations/payment/contracts/payment.gateway";
import type { NormalizedPaymentWebhookEvent } from "@/integrations/payment/contracts/payment-webhook-event";

/**
 * Plays the provider. An adapter implements it with recorded HTTP answers:
 * the suite never reaches the network.
 */
export interface PaymentContractSetup {
  readonly activeSubscriptionId: string;
  readonly canceledSubscriptionId: string;
  readonly gateway: PaymentGateway;
  /** The provider refuses the next checkout for good. */
  readonly rejectNextCheckout: () => void;
  readonly unknownSubscriptionId: string;
  /** One webhook of each type, signed by the provider. */
  readonly webhooks: Readonly<
    Record<NormalizedPaymentWebhookEvent["type"], VerifyWebhookInput>
  >;
}

/** In `BRL`, the currency that every provider accepts. */
export const CHECKOUT_INPUT: CreateCheckoutSessionInput = {
  amountCents: 4990,
  billingInterval: "MONTHLY",
  cancelUrl: "https://app.acme.test/billing?checkout=canceled",
  currency: "BRL",
  description: "Pro plan",
  externalPriceId: "price-pro-monthly",
  idempotencyKey: "checkout-1",
  organizationId: "0192f0c1-2d3e-7a4b-8c5d-6e7f8091a2b3",
  planCode: "pro_monthly",
  quantity: 1,
  successUrl: "https://app.acme.test/billing?checkout=success",
};

const HTTPS_URL = /^https:\/\//u;
const NOT_EMPTY = /./u;

const SUBSCRIPTION_FIELDS = {
  externalCustomerId: expect.any(String),
  externalSubscriptionId: expect.any(String),
  organizationId: CHECKOUT_INPUT.organizationId,
  planCode: CHECKOUT_INPUT.planCode,
};
const INVOICE_FIELDS = {
  ...SUBSCRIPTION_FIELDS,
  amountCents: CHECKOUT_INPUT.amountCents,
  currency: CHECKOUT_INPUT.currency,
  externalInvoiceId: expect.any(String),
  periodEnd: expect.any(Date),
  periodStart: expect.any(Date),
};

const updateOf = (externalSubscriptionId: string) => ({
  externalSubscriptionId,
  idempotencyKey: "update-1",
  newAmountCents: 49_900,
  newBillingInterval: "YEARLY" as const,
  newExternalPriceId: "price-pro-yearly",
  newPlanCode: "pro_yearly",
  quantity: 1,
});

/**
 * Shared behaviour of every `PaymentGateway` (T5.04a): runs against the
 * `FakePaymentGateway` and each adapter, so the fake cannot drift. Only what
 * all providers do: the effect of a repeated `idempotencyKey` is not here
 * (ADR-0043, item 5).
 */
export const describePaymentGatewayContract = (
  name: string,
  setup: () => PaymentContractSetup | Promise<PaymentContractSetup>
): void => {
  describe(`${name} — PaymentGateway contract`, () => {
    let context: PaymentContractSetup;
    let gateway: PaymentGateway;

    beforeEach(async () => {
      context = await setup();
      ({ gateway } = context);
    });

    it("creates a checkout session with its URL", async () => {
      const result = await gateway.createCheckoutSession(CHECKOUT_INPUT);

      expect(result.value).toEqual({
        checkoutUrl: expect.stringMatching(HTTPS_URL),
        sessionId: expect.stringMatching(NOT_EMPTY),
      });
    });

    it("returns PaymentRejectedError for a refused checkout", async () => {
      context.rejectNextCheckout();

      const result = await gateway.createCheckoutSession(CHECKOUT_INPUT);

      expect(result.value).toBeInstanceOf(PaymentRejectedError);
    });

    it("changes the plan, cancels and reactivates a subscription", async () => {
      const externalSubscriptionId = context.activeSubscriptionId;
      const results = [
        await gateway.updateSubscriptionPlan(updateOf(externalSubscriptionId)),
        await gateway.cancelSubscription({
          externalSubscriptionId,
          idempotencyKey: "schedule-1",
          immediately: false,
        }),
        await gateway.reactivateSubscription({
          externalSubscriptionId,
          idempotencyKey: "reactivate-1",
        }),
        await gateway.cancelSubscription({
          externalSubscriptionId,
          idempotencyKey: "cancel-1",
          immediately: true,
        }),
      ];

      expect(results.map((result) => result.isRight())).toEqual([
        true,
        true,
        true,
        true,
      ]);
    });

    it("cancels a subscription that is already canceled", async () => {
      const result = await gateway.cancelSubscription({
        externalSubscriptionId: context.canceledSubscriptionId,
        idempotencyKey: "cancel-1",
        immediately: true,
      });

      expect(result.isRight()).toBe(true);
    });

    it("does not reactivate a canceled subscription", async () => {
      const result = await gateway.reactivateSubscription({
        externalSubscriptionId: context.canceledSubscriptionId,
        idempotencyKey: "reactivate-1",
      });

      expect(result.value).toBeInstanceOf(PaymentRejectedError);
    });

    it("returns ExternalSubscriptionNotFoundError for an unknown one", async () => {
      const externalSubscriptionId = context.unknownSubscriptionId;
      const results = [
        await gateway.updateSubscriptionPlan(updateOf(externalSubscriptionId)),
        await gateway.cancelSubscription({
          externalSubscriptionId,
          idempotencyKey: "cancel-1",
          immediately: true,
        }),
        await gateway.reactivateSubscription({
          externalSubscriptionId,
          idempotencyKey: "reactivate-1",
        }),
      ];

      for (const { value } of results) {
        expect(value).toBeInstanceOf(ExternalSubscriptionNotFoundError);
      }
    });

    it.each([
      ["INVOICE_PAID", { ...INVOICE_FIELDS, paidAt: expect.any(Date) }],
      [
        "INVOICE_PAYMENT_FAILED",
        { ...INVOICE_FIELDS, failedAt: expect.any(Date) },
      ],
      [
        "SUBSCRIPTION_ENDED",
        { ...SUBSCRIPTION_FIELDS, endedAt: expect.any(Date) },
      ],
      ["IGNORED", {}],
    ] as const)("normalizes a webhook into %s", async (type, fields) => {
      const result = await gateway.verifyAndParseWebhook(
        context.webhooks[type]
      );

      expect(result.value).toMatchObject({
        ...fields,
        eventType: expect.stringMatching(NOT_EMPTY),
        externalEventId: expect.stringMatching(NOT_EMPTY),
        type,
      });
    });

    it.each(["", "wrong"])(
      'returns InvalidWebhookSignatureError for the signature "%s"',
      async (signatureHeader) => {
        const result = await gateway.verifyAndParseWebhook({
          ...context.webhooks.INVOICE_PAID,
          signatureHeader,
        });

        expect(result.value).toBeInstanceOf(InvalidWebhookSignatureError);
      }
    );
  });
};
