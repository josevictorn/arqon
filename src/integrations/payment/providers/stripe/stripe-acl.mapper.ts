import Stripe from "stripe";
import { PaymentConfigurationError } from "@/integrations/payment/contracts/payment.errors";
import type { CheckoutSession } from "@/integrations/payment/contracts/payment.gateway";
import type { PaymentCurrency } from "@/integrations/payment/contracts/payment.types";
import type {
  IgnoredWebhookEvent,
  NormalizedPaymentWebhookEvent,
} from "@/integrations/payment/contracts/payment-webhook-event";
import type { LogAttributes } from "@/shared/application/logging/logger.port";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";

const BAD_REQUEST = 400;
const PAYMENT_REQUIRED = 402;
const NOT_FOUND = 404;
const CONFLICT = 409;
const TOO_MANY_REQUESTS = 429;
const MS_PER_SECOND = 1000;
const TIMEOUT_CODE = "ETIMEDOUT";
const MISSING_RESOURCE_CODE = "resource_missing";
/** `line_items[0][price]` in a checkout, `items[0][price]` in an update. */
const PRICE_PARAM_SUFFIX = "[price]";

const REJECTION_STATUSES: ReadonlySet<number | undefined> = new Set([
  BAD_REQUEST,
  PAYMENT_REQUIRED,
  NOT_FOUND,
]);

/** Keys of the subscription metadata: the webhooks give them back. */
interface SubscriptionMetadata {
  readonly organizationId?: string;
  readonly planCode: string;
}

const toDate = (seconds: number): Date => new Date(seconds * MS_PER_SECOND);

const idOf = (reference: string | { readonly id: string }): string =>
  typeof reference === "string" ? reference : reference.id;

const toCurrency = (currency: string): PaymentCurrency | null => {
  const code = currency.toUpperCase();
  return code === "BRL" || code === "USD" ? code : null;
};

const fromMetadata = (metadata: Stripe.Metadata | null) => ({
  organizationId: metadata?.organizationId ?? null,
  planCode: metadata?.planCode ?? null,
});

/**
 * The service period is in the lines: `period_start`/`period_end` of a renewal
 * invoice are the ones of the previous cycle. A plan change has a line with the
 * credit of the old plan (negative), which may end long after the new plan, so
 * only the charges count; among them, the one that ends last wins.
 */
const periodOf = (invoice: Stripe.Invoice) => {
  const charges = invoice.lines.data.filter(({ amount }) => amount >= 0);
  const lines = charges.length > 0 ? charges : invoice.lines.data;
  let period = lines[0]?.period ?? {
    end: invoice.period_end,
    start: invoice.period_start,
  };
  for (const line of lines) {
    if (line.period.end > period.end) {
      ({ period } = line);
    }
  }
  return { periodEnd: toDate(period.end), periodStart: toDate(period.start) };
};

/** `null` for an invoice the billing does not know how to keep. */
const toInvoiceFields = (invoice: Stripe.Invoice) => {
  if (!("parent" in invoice)) {
    // Ignoring it would lose a payment in silence.
    throw new PaymentConfigurationError(
      `The Stripe webhook endpoint must use the API version ${Stripe.API_VERSION}.`
    );
  }
  const details = invoice.parent?.subscription_details;
  const currency = toCurrency(invoice.currency);
  if (!(details && invoice.customer) || currency === null) {
    return null;
  }
  return {
    ...fromMetadata(details.metadata),
    ...periodOf(invoice),
    currency,
    externalCustomerId: idOf(invoice.customer),
    externalInvoiceId: invoice.id,
    externalSubscriptionId: idOf(details.subscription),
    hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
  };
};

/** The price of the plan does not exist in this Stripe account or mode. */
const isMissingPrice = (
  error: InstanceType<typeof Stripe.errors.StripeError>
): boolean =>
  error.code === MISSING_RESOURCE_CODE &&
  error.param?.endsWith(PRICE_PARAM_SUFFIX) === true;

/** Translates what the Stripe SDK returns and throws to the payment contract. */
export class StripeAclMapper {
  static toMetadata(metadata: SubscriptionMetadata): Stripe.MetadataParam {
    return { ...metadata };
  }

  static toCheckoutSession(
    session: Pick<Stripe.Checkout.Session, "id" | "url">
  ): CheckoutSession {
    if (session.url === null) {
      throw new Error("Stripe answered without the checkout URL.");
    }
    return { checkoutUrl: session.url, sessionId: session.id };
  }

  /** Whether the subscription is over: it can no longer change. */
  static isEnded({ status }: Pick<Stripe.Subscription, "status">): boolean {
    return status === "canceled" || status === "incomplete_expired";
  }

  static toWebhookEvent(event: Stripe.Event): NormalizedPaymentWebhookEvent {
    const base = { eventType: event.type, externalEventId: event.id };
    const ignored: IgnoredWebhookEvent = { ...base, type: "IGNORED" };
    switch (event.type) {
      case "invoice.paid": {
        const invoice = event.data.object;
        const fields = toInvoiceFields(invoice);
        return fields === null
          ? ignored
          : {
              ...base,
              ...fields,
              amountCents: invoice.amount_paid,
              paidAt: toDate(
                invoice.status_transitions.paid_at ?? event.created
              ),
              type: "INVOICE_PAID",
            };
      }
      case "invoice.payment_failed": {
        const invoice = event.data.object;
        const fields = toInvoiceFields(invoice);
        return fields === null
          ? ignored
          : {
              ...base,
              ...fields,
              amountCents: invoice.amount_due,
              failedAt: toDate(event.created),
              // The event does not carry it; reading it needs a request.
              failureReason: null,
              type: "INVOICE_PAYMENT_FAILED",
            };
      }
      case "customer.subscription.deleted": {
        const subscription = event.data.object;
        return {
          ...base,
          ...fromMetadata(subscription.metadata),
          endedAt: toDate(subscription.ended_at ?? event.created),
          externalCustomerId: idOf(subscription.customer),
          externalSubscriptionId: subscription.id,
          type: "SUBSCRIPTION_ENDED",
        };
      }
      default:
        return ignored;
    }
  }

  static isNotFound(error: unknown): boolean {
    return (
      error instanceof Stripe.errors.StripeError &&
      error.statusCode === NOT_FOUND &&
      !isMissingPrice(error)
    );
  }

  /** Whether Stripe refused the operation for good (declined card, bad data). */
  static isRejection(
    error: unknown
  ): error is InstanceType<typeof Stripe.errors.StripeError> {
    return (
      error instanceof Stripe.errors.StripeError &&
      // `400` too: a used key with other data, and one kind of rate limit.
      !(error instanceof Stripe.errors.StripeIdempotencyError) &&
      !(error instanceof Stripe.errors.StripeRateLimitError) &&
      !isMissingPrice(error) &&
      REJECTION_STATUSES.has(error.statusCode)
    );
  }

  /** What tells why Stripe refused; never its message, which may have data. */
  static toRejectionLog(
    error: InstanceType<typeof Stripe.errors.StripeError>
  ): LogAttributes {
    return {
      paymentRejection: {
        declineCode: error.decline_code,
        param: error.param,
        reason: error.code,
        requestId: error.requestId,
      },
    };
  }

  /** The exception to throw in place of an error that is not a rejection. */
  static toException(error: unknown): unknown {
    if (!(error instanceof Stripe.errors.StripeError)) {
      return error;
    }
    if (error instanceof Stripe.errors.StripeConnectionError) {
      const { detail } = error;
      return typeof detail === "object" &&
        "code" in detail &&
        detail.code === TIMEOUT_CODE
        ? TransientIntegrationError.timeout(error)
        : TransientIntegrationError.network(error);
    }
    if (error instanceof Stripe.errors.StripeRateLimitError) {
      return TransientIntegrationError.fromHttpStatus(TOO_MANY_REQUESTS, {
        cause: error,
      });
    }
    const { statusCode } = error;
    if (statusCode === undefined) {
      // An answer that is not JSON, such as the page of a proxy.
      return new TransientIntegrationError(
        "server_error",
        "Stripe gave an answer that could not be read.",
        { cause: error }
      );
    }
    if (TransientIntegrationError.isTransientStatus(statusCode)) {
      return TransientIntegrationError.fromHttpStatus(statusCode, {
        cause: error,
      });
    }
    if (statusCode === CONFLICT) {
      // The attempt that timed out still holds the idempotency key.
      return new TransientIntegrationError(
        "server_error",
        "Stripe is still processing a request with the same key.",
        { cause: error, upstreamStatus: statusCode }
      );
    }
    if (isMissingPrice(error)) {
      return new PaymentConfigurationError(
        `The price of the plan does not exist in Stripe (${error.param}, request ${error.requestId}).`,
        { cause: error }
      );
    }
    return new PaymentConfigurationError(
      `Stripe refused the request (HTTP ${statusCode}, ${error.type}).`,
      { cause: error }
    );
  }
}
