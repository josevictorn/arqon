import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentConfigurationError } from "@/integrations/payment/contracts/payment.errors";
import { CHECKOUT_INPUT } from "@/test/contracts/payment-gateway.contract";
import {
  ASAAS_EVENTS,
  ASAAS_IDS,
  asaasEvent,
  asaasPayment,
  asaasSubscription,
} from "@/test/support/asaas-api";
import { AsaasAclMapper } from "./asaas-acl.mapper";

const { organizationId } = CHECKOUT_INPUT;

const INVOICE_FIELDS = {
  amountCents: 4990,
  currency: "BRL",
  externalCustomerId: ASAAS_IDS.customer,
  externalInvoiceId: ASAAS_IDS.paid,
  externalSubscriptionId: ASAAS_IDS.active,
  hostedInvoiceUrl: "https://www.asaas.com/i/test",
  organizationId,
  periodEnd: new Date("2026-03-10T03:00:00.000Z"),
  periodStart: new Date("2026-02-10T03:00:00.000Z"),
  planCode: "pro_monthly",
};
const OCCURRED_AT = new Date("2026-02-11T01:45:03.000Z");

const paidWith = (changes: object) =>
  AsaasAclMapper.toWebhookEvent(
    asaasEvent("PAYMENT_CONFIRMED", {
      payment: { ...asaasPayment(), ...changes },
    })
  );

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-02-20T12:00:00.000Z") });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AsaasAclMapper.toWebhookEvent", () => {
  it("converts a confirmed payment", () => {
    expect(AsaasAclMapper.toWebhookEvent(ASAAS_EVENTS.INVOICE_PAID)).toEqual({
      ...INVOICE_FIELDS,
      eventType: "PAYMENT_CONFIRMED",
      externalEventId: "evt_PAYMENT_CONFIRMED&1",
      paidAt: OCCURRED_AT,
      type: "INVOICE_PAID",
    });
  });

  it("converts an overdue payment", () => {
    expect(
      AsaasAclMapper.toWebhookEvent(ASAAS_EVENTS.INVOICE_PAYMENT_FAILED)
    ).toEqual({
      ...INVOICE_FIELDS,
      eventType: "PAYMENT_OVERDUE",
      externalEventId: "evt_PAYMENT_OVERDUE&1",
      failedAt: OCCURRED_AT,
      failureReason: null,
      type: "INVOICE_PAYMENT_FAILED",
    });
  });

  it("converts a removed subscription", () => {
    expect(
      AsaasAclMapper.toWebhookEvent(ASAAS_EVENTS.SUBSCRIPTION_ENDED)
    ).toEqual({
      endedAt: OCCURRED_AT,
      eventType: "SUBSCRIPTION_DELETED",
      externalCustomerId: ASAAS_IDS.customer,
      externalEventId: "evt_SUBSCRIPTION_DELETED&1",
      externalSubscriptionId: ASAAS_IDS.active,
      organizationId,
      planCode: "pro_monthly",
      type: "SUBSCRIPTION_ENDED",
    });
  });

  it("ends a subscription that came without the reference", () => {
    const event = asaasEvent("SUBSCRIPTION_DELETED", {
      subscription: { ...asaasSubscription(), externalReference: null },
    });

    expect(AsaasAclMapper.toWebhookEvent(event)).toMatchObject({
      organizationId: null,
      planCode: null,
      type: "SUBSCRIPTION_ENDED",
    });
  });

  it.each([
    "PAYMENT_CREATED",
    "PAYMENT_RECEIVED",
    "SUBSCRIPTION_INACTIVATED",
    "SOMETHING_NEW",
  ])("ignores %s", (type) => {
    expect(AsaasAclMapper.toWebhookEvent(asaasEvent(type, {}))).toEqual({
      eventType: type,
      externalEventId: `evt_${type}&1`,
      type: "IGNORED",
    });
  });

  it.each([
    ["without a subscription", { subscription: null }],
    ["of another system", { externalReference: "order-42" }],
  ])("ignores a payment %s", (_, changes) => {
    expect(paidWith(changes).type).toBe("IGNORED");
  });

  it("fails on a subscription payment without the reference", () => {
    expect(() => paidWith({ externalReference: null })).toThrow(
      PaymentConfigurationError
    );
  });

  it.each([
    [19.99, 1999],
    [0.29, 29],
    [1.1, 110],
    [1234.56, 123_456],
    [100, 10_000],
  ])("converts %d to %i cents", (value, amountCents) => {
    expect(paidWith({ value })).toMatchObject({ amountCents });
  });

  it.each([
    ["MONTHLY", "2026-01-31", "2026-02-28"],
    ["MONTHLY", "2026-12-15", "2027-01-15"],
    ["YEARLY", "2028-02-29", "2029-02-28"],
  ])("ends the %s period of %s at %s", (interval, dueDate, end) => {
    expect(
      paidWith({
        dueDate,
        externalReference: `${organizationId}:${interval}:pro`,
      })
    ).toMatchObject({ periodEnd: new Date(`${end}T03:00:00.000Z`) });
  });
});

describe("AsaasAclMapper.toCheckoutRequest", () => {
  it("starts today in Brasília and respects the limits of the item", () => {
    vi.setSystemTime(new Date("2026-02-21T01:00:00.000Z"));

    expect(
      AsaasAclMapper.toCheckoutRequest({
        ...CHECKOUT_INPUT,
        amountCents: 1999,
        billingInterval: "YEARLY",
        description: "x".repeat(200),
        quantity: 3,
      })
    ).toMatchObject({
      items: [
        {
          description: "x".repeat(150),
          name: "x".repeat(30),
          quantity: 3,
          value: 19.99,
        },
      ],
      subscription: { cycle: "YEARLY", nextDueDate: "2026-02-20" },
    });
  });
});

describe("AsaasAclMapper.nextDueDate", () => {
  const pending = {
    ...asaasPayment(ASAAS_IDS.pending),
    dueDate: "2026-03-12",
    status: "PENDING",
  };

  it("is the end of the last billed period, not of the pending charge", () => {
    expect(
      AsaasAclMapper.nextDueDate(asaasSubscription(), [pending, asaasPayment()])
    ).toBe("2026-03-10");
  });

  it("uses the interval paid for, not the one of a later plan change", () => {
    const yearly = { ...asaasSubscription(), cycle: "YEARLY" };

    expect(AsaasAclMapper.nextDueDate(yearly, [asaasPayment()])).toBe(
      "2026-03-10"
    );
    expect(
      AsaasAclMapper.nextDueDate(yearly, [
        { ...asaasPayment(), externalReference: null },
      ])
    ).toBe("2027-02-10");
  });

  it("falls back to the pending charge, then to the subscription", () => {
    const weekly = { ...asaasSubscription(), cycle: "WEEKLY" };
    const unknown = { ...asaasPayment(), externalReference: null };
    const removed = { ...asaasPayment(), deleted: true };

    expect(AsaasAclMapper.nextDueDate(weekly, [unknown, pending])).toBe(
      "2026-03-12"
    );
    expect(AsaasAclMapper.nextDueDate(weekly, [removed])).toBe("2026-04-10");
  });

  it("is never in the past", () => {
    const old = { ...asaasPayment(), dueDate: "2025-10-10" };

    expect(AsaasAclMapper.nextDueDate(asaasSubscription(), [old])).toBe(
      "2026-02-20"
    );
    expect(
      AsaasAclMapper.nextDueDate(
        { ...asaasSubscription(), nextDueDate: null },
        []
      )
    ).toBe("2026-02-20");
  });
});
