import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { PaymentConfigurationError } from "@/integrations/payment/contracts/payment.errors";
import {
  STRIPE_DATES,
  STRIPE_EVENTS,
  STRIPE_IDS,
  stripeEvent,
  stripeInvoice,
} from "@/test/support/stripe-api";
import { StripeAclMapper } from "./stripe-acl.mapper";

const ORGANIZATION_ID = "0192f0c1-2d3e-7a4b-8c5d-6e7f8091a2b3";

/** The fixtures only have the fields that the mapper reads. */
const map = (event: object) =>
  StripeAclMapper.toWebhookEvent(event as Stripe.Event);

const mapPaid = (changes: object) =>
  map(stripeEvent("invoice.paid", { ...stripeInvoice(), ...changes }));

const INVOICE = {
  amountCents: 4990,
  currency: "BRL",
  externalCustomerId: STRIPE_IDS.customer,
  externalInvoiceId: STRIPE_IDS.invoice,
  externalSubscriptionId: STRIPE_IDS.active,
  hostedInvoiceUrl: "https://invoice.stripe.com/i/test",
  organizationId: ORGANIZATION_ID,
  periodEnd: new Date(STRIPE_DATES.periodEnd),
  periodStart: new Date(STRIPE_DATES.periodStart),
  planCode: "pro_monthly",
};

describe("StripeAclMapper.toWebhookEvent", () => {
  it("converts a paid invoice, with the period of its line", () => {
    expect(map(STRIPE_EVENTS.INVOICE_PAID)).toEqual({
      ...INVOICE,
      eventType: "invoice.paid",
      externalEventId: "evt_invoice.paid",
      paidAt: new Date(STRIPE_DATES.paid),
      type: "INVOICE_PAID",
    });
  });

  it("converts a failed charge, with the amount due", () => {
    expect(map(STRIPE_EVENTS.INVOICE_PAYMENT_FAILED)).toEqual({
      ...INVOICE,
      eventType: "invoice.payment_failed",
      externalEventId: "evt_invoice.payment_failed",
      failedAt: new Date(STRIPE_DATES.created),
      failureReason: null,
      type: "INVOICE_PAYMENT_FAILED",
    });
  });

  it("converts the end of a subscription", () => {
    expect(map(STRIPE_EVENTS.SUBSCRIPTION_ENDED)).toEqual({
      endedAt: new Date(STRIPE_DATES.ended),
      eventType: "customer.subscription.deleted",
      externalCustomerId: STRIPE_IDS.customer,
      externalEventId: "evt_customer.subscription.deleted",
      externalSubscriptionId: STRIPE_IDS.active,
      organizationId: ORGANIZATION_ID,
      planCode: "pro_monthly",
      type: "SUBSCRIPTION_ENDED",
    });
  });

  it("uses the line that ends last, whatever the order", () => {
    const lines = [
      { amount: 10, period: { end: 200, start: 100 } },
      { amount: 30, period: { end: 900, start: 150 } },
      { amount: 20, period: { end: 300, start: 120 } },
    ];

    expect(mapPaid({ lines: { data: lines } })).toMatchObject({
      periodEnd: new Date(900_000),
      periodStart: new Date(150_000),
    });
  });

  it("uses the new plan, not the longer credit of a yearly one", () => {
    const credit = { amount: -82_500, period: { end: 900, start: 150 } };
    const charge = { amount: 4990, period: { end: 300, start: 150 } };

    for (const data of [
      [credit, charge],
      [charge, credit],
    ]) {
      expect(mapPaid({ lines: { data } })).toMatchObject({
        periodEnd: new Date(300_000),
        periodStart: new Date(150_000),
      });
    }
  });

  it("uses the credit when the invoice has nothing else", () => {
    const data = [{ amount: -100, period: { end: 900, start: 150 } }];

    expect(mapPaid({ lines: { data } })).toMatchObject({
      periodEnd: new Date(900_000),
      periodStart: new Date(150_000),
    });
  });

  it("falls back to what the invoice and the event have", () => {
    const event = mapPaid({
      customer: { id: "cus_expanded" },
      hosted_invoice_url: undefined,
      lines: { data: [] },
      parent: {
        subscription_details: { metadata: null, subscription: "sub_1" },
      },
      status_transitions: { paid_at: null },
    });

    expect(event).toMatchObject({
      externalCustomerId: "cus_expanded",
      hostedInvoiceUrl: null,
      organizationId: null,
      paidAt: new Date(STRIPE_DATES.created),
      periodEnd: new Date(STRIPE_DATES.periodStart),
      periodStart: new Date(STRIPE_DATES.previousPeriodStart),
      planCode: null,
    });
  });

  it.each([
    ["an unknown type", STRIPE_EVENTS.IGNORED],
    [
      "an invoice without a subscription",
      stripeEvent("invoice.paid", { ...stripeInvoice(), parent: null }),
    ],
    [
      "an invoice without a customer",
      stripeEvent("invoice.paid", { ...stripeInvoice(), customer: null }),
    ],
    [
      "a currency the billing does not have",
      stripeEvent("invoice.payment_failed", {
        ...stripeInvoice(),
        currency: "eur",
      }),
    ],
  ])("ignores %s", (_, event) => {
    expect(map(event)).toEqual({
      eventType: event.type,
      externalEventId: event.id,
      type: "IGNORED",
    });
  });

  it("fails on an invoice of an old API version, never ignores it", () => {
    const { parent: _, ...oldInvoice } = stripeInvoice();

    expect(() => map(stripeEvent("invoice.paid", oldInvoice))).toThrow(
      PaymentConfigurationError
    );
  });
});

describe("StripeAclMapper errors", () => {
  const { StripeAPIError, StripeConnectionError } = Stripe.errors;

  it("tells a timeout from a network failure", () => {
    const timeout = Object.assign(new Error("slow"), { code: "ETIMEDOUT" });
    const errorWith = (detail: Error) =>
      new StripeConnectionError({
        detail,
        type: "api_error",
      } as unknown as ConstructorParameters<typeof StripeConnectionError>[0]);

    expect(StripeAclMapper.toException(errorWith(timeout))).toMatchObject({
      failure: "timeout",
      name: "TransientIntegrationError",
    });
    expect(
      StripeAclMapper.toException(errorWith(new Error("reset")))
    ).toMatchObject({
      failure: "network",
      name: "TransientIntegrationError",
    });
  });

  it("takes an unreadable answer as transient", () => {
    const error = new StripeAPIError({
      message: "Invalid JSON",
    } as unknown as ConstructorParameters<typeof StripeAPIError>[0]);

    expect(StripeAclMapper.toException(error)).toMatchObject({
      failure: "server_error",
      name: "TransientIntegrationError",
    });
  });

  it("keeps an error that is not from Stripe", () => {
    const error = new Error("bug");

    expect(StripeAclMapper.isRejection(error)).toBe(false);
    expect(StripeAclMapper.toException(error)).toBe(error);
  });

  it("refuses a checkout without its URL", () => {
    expect(() =>
      StripeAclMapper.toCheckoutSession({ id: "cs_test", url: null })
    ).toThrow("checkout URL");
  });
});
