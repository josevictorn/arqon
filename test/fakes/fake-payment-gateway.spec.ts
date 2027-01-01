import { describe, expect, it } from "vitest";
import {
  InvalidWebhookSignatureError,
  PaymentRejectedError,
  UnsupportedCurrencyError,
} from "@/integrations/payment/contracts/payment.errors";
import type {
  InvoicePaidWebhookEvent,
  NormalizedPaymentWebhookEvent,
} from "@/integrations/payment/contracts/payment-webhook-event";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";
import {
  CHECKOUT_INPUT,
  describePaymentGatewayContract,
} from "@/test/contracts/payment-gateway.contract";
import { FakePaymentGateway } from "./fake-payment-gateway";

const INVOICE = {
  amountCents: CHECKOUT_INPUT.amountCents,
  currency: CHECKOUT_INPUT.currency,
  externalCustomerId: "customer-1",
  externalInvoiceId: "invoice-1",
  externalSubscriptionId: "subscription-1",
  hostedInvoiceUrl: null,
  organizationId: CHECKOUT_INPUT.organizationId,
  periodEnd: new Date("2026-02-01T00:00:00Z"),
  periodStart: new Date("2026-01-01T00:00:00Z"),
  planCode: CHECKOUT_INPUT.planCode,
};
const PAID: InvoicePaidWebhookEvent = {
  ...INVOICE,
  eventType: "invoice.paid",
  externalEventId: "event-1",
  paidAt: new Date("2026-01-01T00:00:00Z"),
  type: "INVOICE_PAID",
};
const FAILED: NormalizedPaymentWebhookEvent = {
  ...INVOICE,
  eventType: "invoice.payment_failed",
  externalEventId: "event-2",
  failedAt: new Date("2026-01-01T00:00:00Z"),
  failureReason: "card_declined",
  type: "INVOICE_PAYMENT_FAILED",
};
const ENDED: NormalizedPaymentWebhookEvent = {
  endedAt: new Date("2026-02-01T00:00:00Z"),
  eventType: "subscription.ended",
  externalCustomerId: INVOICE.externalCustomerId,
  externalEventId: "event-3",
  externalSubscriptionId: INVOICE.externalSubscriptionId,
  organizationId: INVOICE.organizationId,
  planCode: INVOICE.planCode,
  type: "SUBSCRIPTION_ENDED",
};
const IGNORED: NormalizedPaymentWebhookEvent = {
  eventType: "customer.created",
  externalEventId: "event-4",
  type: "IGNORED",
};

/** Pays a new checkout and gives the id of its subscription. */
const subscribe = async (
  gateway: FakePaymentGateway,
  idempotencyKey = "subscribe"
): Promise<string> => {
  const result = await gateway.createCheckoutSession({
    ...CHECKOUT_INPUT,
    idempotencyKey,
  });
  if (result.isLeft()) {
    throw new Error("Expected a checkout session.");
  }
  return gateway.completeCheckout(result.value.sessionId)
    .externalSubscriptionId;
};

describePaymentGatewayContract("FakePaymentGateway", async () => {
  const gateway = new FakePaymentGateway();
  const activeSubscriptionId = await subscribe(gateway, "active");
  const canceledSubscriptionId = await subscribe(gateway, "canceled");
  await gateway.cancelSubscription({
    externalSubscriptionId: canceledSubscriptionId,
    idempotencyKey: "setup-cancel",
    immediately: true,
  });
  return {
    activeSubscriptionId,
    canceledSubscriptionId,
    gateway,
    rejectNextCheckout: () =>
      gateway.failNext("createCheckoutSession", new PaymentRejectedError()),
    unknownSubscriptionId: "unknown",
    webhooks: {
      IGNORED: gateway.signWebhook(IGNORED),
      INVOICE_PAID: gateway.signWebhook(PAID),
      INVOICE_PAYMENT_FAILED: gateway.signWebhook(FAILED),
      SUBSCRIPTION_ENDED: gateway.signWebhook(ENDED),
    },
  };
});

describe("FakePaymentGateway", () => {
  it("starts one subscription per paid checkout", async () => {
    const gateway = new FakePaymentGateway();
    const id = await subscribe(gateway);
    const [checkout] = gateway.checkouts;

    expect(gateway.subscription(id)).toMatchObject({
      amountCents: CHECKOUT_INPUT.amountCents,
      cancelAtPeriodEnd: false,
      organizationId: CHECKOUT_INPUT.organizationId,
      planCode: CHECKOUT_INPUT.planCode,
      status: "ACTIVE",
    });
    expect(gateway.completeCheckout(checkout?.sessionId ?? "")).toBe(
      gateway.subscription(id)
    );
    expect(() => gateway.completeCheckout("unknown")).toThrow("unknown");
  });

  it("applies plan change, scheduled cancel, reactivation and cancel", async () => {
    const gateway = new FakePaymentGateway();
    const externalSubscriptionId = await subscribe(gateway);

    await gateway.updateSubscriptionPlan({
      externalSubscriptionId,
      idempotencyKey: "update",
      newAmountCents: 49_900,
      newBillingInterval: "YEARLY",
      newExternalPriceId: null,
      newPlanCode: "pro_yearly",
      quantity: 2,
    });
    expect(gateway.subscription(externalSubscriptionId)).toMatchObject({
      amountCents: 49_900,
      billingInterval: "YEARLY",
      externalPriceId: null,
      planCode: "pro_yearly",
      quantity: 2,
    });

    await gateway.cancelSubscription({
      externalSubscriptionId,
      idempotencyKey: "schedule",
      immediately: false,
    });
    expect(gateway.subscription(externalSubscriptionId)).toMatchObject({
      cancelAtPeriodEnd: true,
      status: "ACTIVE",
    });

    await gateway.reactivateSubscription({
      externalSubscriptionId,
      idempotencyKey: "reactivate",
    });
    expect(gateway.subscription(externalSubscriptionId)).toMatchObject({
      cancelAtPeriodEnd: false,
      status: "ACTIVE",
    });

    await gateway.cancelSubscription({
      externalSubscriptionId,
      idempotencyKey: "cancel",
      immediately: true,
    });
    expect(gateway.subscription(externalSubscriptionId)?.status).toBe(
      "CANCELED"
    );
  });

  it("creates one checkout for a repeated idempotencyKey", async () => {
    const gateway = new FakePaymentGateway();

    const first = await gateway.createCheckoutSession(CHECKOUT_INPUT);
    const second = await gateway.createCheckoutSession(CHECKOUT_INPUT);

    expect(second.value).toEqual(first.value);
    expect(gateway.checkouts).toHaveLength(1);
  });

  it("does not apply a repeated change again", async () => {
    const gateway = new FakePaymentGateway();
    const externalSubscriptionId = await subscribe(gateway);
    const schedule = {
      externalSubscriptionId,
      idempotencyKey: "schedule",
      immediately: false,
    };
    await gateway.cancelSubscription(schedule);
    await gateway.reactivateSubscription({
      externalSubscriptionId,
      idempotencyKey: "reactivate",
    });

    const repeated = await gateway.cancelSubscription(schedule);

    expect(repeated.isRight()).toBe(true);
    expect(gateway.subscription(externalSubscriptionId)).toMatchObject({
      cancelAtPeriodEnd: false,
    });
  });

  it("refuses an idempotencyKey used by a different request", async () => {
    const gateway = new FakePaymentGateway();
    await gateway.createCheckoutSession(CHECKOUT_INPUT);

    await expect(
      gateway.createCheckoutSession({ ...CHECKOUT_INPUT, quantity: 2 })
    ).rejects.toThrow("idempotencyKey");
  });

  it("returns UnsupportedCurrencyError outside its currencies", async () => {
    const gateway = new FakePaymentGateway({
      currencies: ["BRL"],
      provider: "asaas",
    });

    const result = await gateway.createCheckoutSession({
      ...CHECKOUT_INPUT,
      currency: "USD",
    });

    expect(result.value).toBeInstanceOf(UnsupportedCurrencyError);
    expect(result.value).toMatchObject({
      args: { currency: "USD", provider: "asaas" },
    });
    expect(gateway.checkouts).toEqual([]);
  });

  it("fails as programmed, in order, then works with the same key", async () => {
    const gateway = new FakePaymentGateway();
    gateway.failNext(
      "createCheckoutSession",
      TransientIntegrationError.timeout()
    );
    gateway.failNext("createCheckoutSession", new PaymentRejectedError());

    await expect(
      gateway.createCheckoutSession(CHECKOUT_INPUT)
    ).rejects.toBeInstanceOf(TransientIntegrationError);
    const rejected = await gateway.createCheckoutSession(CHECKOUT_INPUT);
    const created = await gateway.createCheckoutSession(CHECKOUT_INPUT);

    expect(rejected.value).toBeInstanceOf(PaymentRejectedError);
    expect(created.isRight()).toBe(true);
    expect(gateway.checkouts).toHaveLength(1);
  });

  it("refuses a changed body and a webhook of another instance", async () => {
    const gateway = new FakePaymentGateway();
    const webhook = gateway.signWebhook(PAID);

    const changed = await gateway.verifyAndParseWebhook({
      ...webhook,
      rawBody: Buffer.from(webhook.rawBody.toString().replace("4990", "1")),
    });
    const foreign = await new FakePaymentGateway().verifyAndParseWebhook(
      webhook
    );

    expect(changed.value).toBeInstanceOf(InvalidWebhookSignatureError);
    expect(foreign.value).toBeInstanceOf(InvalidWebhookSignatureError);
  });
});
