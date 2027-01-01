import { PaymentConfigurationError } from "@/integrations/payment/contracts/payment.errors";
import type {
  CheckoutSession,
  CreateCheckoutSessionInput,
  UpdateSubscriptionPlanInput,
} from "@/integrations/payment/contracts/payment.gateway";
import type { PaymentBillingInterval } from "@/integrations/payment/contracts/payment.types";
import type {
  IgnoredWebhookEvent,
  NormalizedPaymentWebhookEvent,
} from "@/integrations/payment/contracts/payment-webhook-event";
import {
  type AsaasCheckout,
  type AsaasEvent,
  type AsaasPayment,
  type AsaasSubscription,
  asaasEventSchema,
  asaasPaymentEventSchema,
  asaasSubscriptionEventSchema,
} from "./asaas-api.schemas";

const CENTS = 100;
const ITEM_NAME_MAX = 30;
const ITEM_DESCRIPTION_MAX = 150;
const ISO_DAY_LENGTH = 10;
/** Asaas dates have no zone: taken as Brasília time, with no DST since 2019. */
const BRASILIA_OFFSET = "-03:00";
const BRASILIA_OFFSET_MS = 10_800_000;
const MONTHS: Readonly<Record<PaymentBillingInterval, number>> = {
  MONTHLY: 1,
  YEARLY: 12,
};
/** `<organizationId>:<interval>:<planCode>` */
const REFERENCE =
  /^(?<organizationId>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):(?<interval>MONTHLY|YEARLY):(?<planCode>.+)$/u;

/**
 * Travels in `externalReference`. The interval is there because the webhook of
 * a payment does not tell the period it pays for.
 */
interface AsaasReference {
  readonly interval: PaymentBillingInterval;
  readonly organizationId: string;
  readonly planCode: string;
}

const formatReference = (reference: AsaasReference): string =>
  `${reference.organizationId}:${reference.interval}:${reference.planCode}`;

/** `null` for one that this app did not write. */
const parseReference = (
  value: string | null | undefined
): AsaasReference | null => {
  const groups = REFERENCE.exec(value ?? "")?.groups;
  return groups === undefined ? null : (groups as unknown as AsaasReference);
};

const toCents = (value: number): number => Math.round(value * CENTS);
const toValue = (cents: number): number => cents / CENTS;

const startOfDay = (day: string): Date =>
  new Date(`${day}T00:00:00${BRASILIA_OFFSET}`);

const toInstant = (dateTime: string): Date =>
  new Date(`${dateTime.replace(" ", "T")}${BRASILIA_OFFSET}`);

const today = (): string =>
  new Date(Date.now() - BRASILIA_OFFSET_MS)
    .toISOString()
    .slice(0, ISO_DAY_LENGTH);

/** January 31st plus one month is the last day of February. */
const addInterval = (day: string, interval: PaymentBillingInterval): string => {
  const date = new Date(`${day}T00:00:00Z`);
  const dayOfMonth = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + MONTHS[interval]);
  if (date.getUTCDate() !== dayOfMonth) {
    date.setUTCDate(0);
  }
  return date.toISOString().slice(0, ISO_DAY_LENGTH);
};

const toInterval = (cycle: string): PaymentBillingInterval | null =>
  cycle === "MONTHLY" || cycle === "YEARLY" ? cycle : null;

const isPending = ({ deleted, status }: AsaasPayment): boolean =>
  deleted !== true && status === "PENDING";

const toPaymentFields = (body: unknown) => {
  const { payment } = asaasPaymentEventSchema.parse(body);
  if (!payment.subscription) {
    return null;
  }
  if (!payment.externalReference) {
    // Ignoring it would lose a payment in silence.
    throw new PaymentConfigurationError(
      "Asaas sent a subscription payment without the externalReference of the checkout."
    );
  }
  const reference = parseReference(payment.externalReference);
  if (reference === null) {
    return null;
  }
  return {
    amountCents: toCents(payment.value),
    currency: "BRL",
    externalCustomerId: payment.customer,
    externalInvoiceId: payment.id,
    externalSubscriptionId: payment.subscription,
    hostedInvoiceUrl: payment.invoiceUrl ?? null,
    organizationId: reference.organizationId,
    periodEnd: startOfDay(addInterval(payment.dueDate, reference.interval)),
    periodStart: startOfDay(payment.dueDate),
    planCode: reference.planCode,
  } as const;
};

const parseEvent = (body: unknown): AsaasEvent => asaasEventSchema.parse(body);

/** Translates between the payment contract and the Asaas API. */
export class AsaasAclMapper {
  static toCheckoutRequest(input: CreateCheckoutSessionInput): object {
    return {
      // Pix and boleto are out of the contract.
      billingTypes: ["CREDIT_CARD"],
      callback: { cancelUrl: input.cancelUrl, successUrl: input.successUrl },
      chargeTypes: ["RECURRENT"],
      externalReference: formatReference({
        interval: input.billingInterval,
        organizationId: input.organizationId,
        planCode: input.planCode,
      }),
      items: [
        {
          description: input.description.slice(0, ITEM_DESCRIPTION_MAX),
          name: input.description.slice(0, ITEM_NAME_MAX),
          quantity: input.quantity,
          value: toValue(input.amountCents),
        },
      ],
      subscription: { cycle: input.billingInterval, nextDueDate: today() },
    };
  }

  static toCheckoutSession(checkout: AsaasCheckout): CheckoutSession {
    return { checkoutUrl: checkout.link, sessionId: checkout.id };
  }

  static toPlanRequest(
    input: UpdateSubscriptionPlanInput,
    subscription: AsaasSubscription,
    payments: readonly AsaasPayment[]
  ) {
    const reference = parseReference(subscription.externalReference);
    if (reference === null) {
      throw new PaymentConfigurationError(
        "The Asaas subscription does not have the externalReference of the checkout."
      );
    }
    return {
      cycle: input.newBillingInterval,
      externalReference: formatReference({
        interval: input.newBillingInterval,
        organizationId: reference.organizationId,
        planCode: input.newPlanCode,
      }),
      nextDueDate: AsaasAclMapper.nextDueDate(subscription, payments),
      value: toValue(input.newAmountCents * input.quantity),
    };
  }

  /** Whether the subscription is over: it can no longer change. */
  static isEnded({ deleted, status }: AsaasSubscription): boolean {
    return deleted === true || status === "EXPIRED";
  }

  /** Charges created ahead (up to 40 days) and not paid yet. */
  static pendingIds(payments: readonly AsaasPayment[]): string[] {
    return payments.filter(isPending).map(({ id }) => id);
  }

  /**
   * When the last billed period ends. The `nextDueDate` of Asaas is no good: it
   * is already past the pending charges, which are removed.
   */
  static nextDueDate(
    subscription: AsaasSubscription,
    payments: readonly AsaasPayment[]
  ): string {
    const ends = payments
      .filter((payment) => payment.deleted !== true && !isPending(payment))
      .flatMap(({ dueDate, externalReference }) => {
        // The one of the payment: the cycle may have changed after it.
        const interval =
          parseReference(externalReference)?.interval ??
          toInterval(subscription.cycle);
        return interval === null ? [] : [addInterval(dueDate, interval)];
      })
      .sort();
    const [firstPending] = payments
      .filter(isPending)
      .map(({ dueDate }) => dueDate)
      .sort();
    const next = ends.at(-1) ?? firstPending ?? subscription.nextDueDate;
    const earliest = today();
    return next && next > earliest ? next : earliest;
  }

  static toWebhookEvent(body: unknown): NormalizedPaymentWebhookEvent {
    const { dateCreated, event, id } = parseEvent(body);
    const base = { eventType: event, externalEventId: id };
    const ignored: IgnoredWebhookEvent = { ...base, type: "IGNORED" };
    const occurredAt = toInstant(dateCreated);
    switch (event) {
      // `PAYMENT_RECEIVED` comes for the same charge, some 32 days later.
      case "PAYMENT_CONFIRMED": {
        const fields = toPaymentFields(body);
        return fields === null
          ? ignored
          : { ...base, ...fields, paidAt: occurredAt, type: "INVOICE_PAID" };
      }
      case "PAYMENT_OVERDUE": {
        const fields = toPaymentFields(body);
        return fields === null
          ? ignored
          : {
              ...base,
              ...fields,
              failedAt: occurredAt,
              failureReason: null,
              type: "INVOICE_PAYMENT_FAILED",
            };
      }
      case "SUBSCRIPTION_DELETED": {
        const { subscription } = asaasSubscriptionEventSchema.parse(body);
        const reference = parseReference(subscription.externalReference);
        return {
          ...base,
          endedAt: occurredAt,
          externalCustomerId: subscription.customer,
          externalSubscriptionId: subscription.id,
          organizationId: reference?.organizationId ?? null,
          planCode: reference?.planCode ?? null,
          type: "SUBSCRIPTION_ENDED",
        };
      }
      default:
        return ignored;
    }
  }
}
