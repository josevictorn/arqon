import type { PaymentCurrency } from "./payment.types";

interface WebhookEventBase {
  /** Name the provider gives to the event, such as `invoice.paid`. */
  readonly eventType: string;
  /** With the provider, identifies the event: each one is processed once. */
  readonly externalEventId: string;
}

interface SubscriptionWebhookEvent extends WebhookEventBase {
  readonly externalCustomerId: string;
  readonly externalSubscriptionId: string;
  /** `null` when the provider did not return the one sent at the checkout. */
  readonly organizationId: string | null;
  /**
   * In an invoice event, the plan of that invoice, which may not be the current
   * one: an old invoice can be paid after a plan change (ADR-0043). `null` when
   * the provider did not return it.
   */
  readonly planCode: string | null;
}

interface InvoiceWebhookEvent extends SubscriptionWebhookEvent {
  readonly amountCents: number;
  readonly currency: PaymentCurrency;
  readonly externalInvoiceId: string;
  readonly hostedInvoiceUrl: string | null;
  readonly periodEnd: Date;
  readonly periodStart: Date;
}

export interface InvoicePaidWebhookEvent extends InvoiceWebhookEvent {
  readonly paidAt: Date;
  readonly type: "INVOICE_PAID";
}

export interface InvoicePaymentFailedWebhookEvent extends InvoiceWebhookEvent {
  readonly failedAt: Date;
  readonly failureReason: string | null;
  readonly type: "INVOICE_PAYMENT_FAILED";
}

export interface SubscriptionEndedWebhookEvent
  extends SubscriptionWebhookEvent {
  readonly endedAt: Date;
  readonly type: "SUBSCRIPTION_ENDED";
}

/** An event that does not matter to the billing; never an error. */
export interface IgnoredWebhookEvent extends WebhookEventBase {
  readonly type: "IGNORED";
}

/** Webhook of any provider in the language of the billing (ADR-0043). */
export type NormalizedPaymentWebhookEvent =
  | InvoicePaidWebhookEvent
  | InvoicePaymentFailedWebhookEvent
  | SubscriptionEndedWebhookEvent
  | IgnoredWebhookEvent;
