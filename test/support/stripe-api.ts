import { createHmac } from "node:crypto";

/**
 * Answers and events in the format of the Stripe API (`2026-12-16.endive`),
 * with made-up data and only the fields that matter. No type of the SDK here:
 * they stay in `providers/stripe/`.
 */

const MS_PER_SECOND = 1000;

export const STRIPE_IDS = {
  active: "sub_active",
  canceled: "sub_canceled",
  customer: "cus_test",
  invoice: "in_test",
  item: "si_test",
  unknown: "sub_unknown",
} as const;

const toSeconds = (iso: string): number => Date.parse(iso) / MS_PER_SECOND;

export const STRIPE_DATES = {
  created: "2026-02-01T00:05:00.000Z",
  ended: "2026-03-01T00:00:00.000Z",
  paid: "2026-02-01T00:04:00.000Z",
  periodEnd: "2026-03-01T00:00:00.000Z",
  periodStart: "2026-02-01T00:00:00.000Z",
  previousPeriodStart: "2026-01-01T00:00:00.000Z",
} as const;

const METADATA = {
  organizationId: "0192f0c1-2d3e-7a4b-8c5d-6e7f8091a2b3",
  planCode: "pro_monthly",
};

export const stripeSubscription = (id: string, status = "active") => ({
  cancel_at_period_end: false,
  customer: STRIPE_IDS.customer,
  ended_at: null as number | null,
  id,
  items: { data: [{ id: STRIPE_IDS.item, object: "subscription_item" }] },
  metadata: METADATA as Record<string, string>,
  object: "subscription",
  status,
});

/** An invoice of a renewal: its own period is the one of the cycle before. */
export const stripeInvoice = () => ({
  amount_due: 4990,
  amount_paid: 4990,
  currency: "brl",
  customer: STRIPE_IDS.customer as string | null,
  hosted_invoice_url: "https://invoice.stripe.com/i/test" as string | null,
  id: STRIPE_IDS.invoice,
  lines: {
    data: [
      {
        amount: 4990,
        period: {
          end: toSeconds(STRIPE_DATES.periodEnd),
          start: toSeconds(STRIPE_DATES.periodStart),
        },
      },
    ],
  },
  object: "invoice",
  parent: {
    subscription_details: {
      metadata: METADATA as Record<string, string> | null,
      subscription: STRIPE_IDS.active,
    },
    type: "subscription_details",
  } as object | null,
  period_end: toSeconds(STRIPE_DATES.periodStart),
  period_start: toSeconds(STRIPE_DATES.previousPeriodStart),
  status_transitions: {
    paid_at: toSeconds(STRIPE_DATES.paid) as number | null,
  },
});

export const stripeEvent = (type: string, object: object) => ({
  api_version: "2026-12-16.endive",
  created: toSeconds(STRIPE_DATES.created),
  data: { object },
  id: `evt_${type}`,
  object: "event",
  type,
});

export const STRIPE_EVENTS = {
  IGNORED: stripeEvent("customer.created", { id: STRIPE_IDS.customer }),
  INVOICE_PAID: stripeEvent("invoice.paid", stripeInvoice()),
  INVOICE_PAYMENT_FAILED: stripeEvent("invoice.payment_failed", {
    ...stripeInvoice(),
    amount_paid: 0,
    status_transitions: { paid_at: null },
  }),
  SUBSCRIPTION_ENDED: stripeEvent("customer.subscription.deleted", {
    ...stripeSubscription(STRIPE_IDS.active, "canceled"),
    ended_at: toSeconds(STRIPE_DATES.ended),
  }),
};

/** Signs as Stripe does: HMAC of `<timestamp>.<body>`, not through the SDK. */
export const signStripeWebhook = (
  event: object,
  secret: string,
  signedAt = Date.now()
) => {
  const rawBody = Buffer.from(JSON.stringify(event));
  const timestamp = Math.floor(signedAt / MS_PER_SECOND);
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody.toString()}`)
    .digest("hex");
  return { rawBody, signatureHeader: `t=${timestamp},v1=${signature}` };
};

export interface StripeRequest {
  readonly body: URLSearchParams;
  readonly headers: Headers;
  readonly method: string;
  readonly path: string;
}

type Answer = () => Promise<Response> | Response;

export const stripeAnswer = (status: number, body: object): Response =>
  Response.json(body, { headers: { "request-id": "req_test" }, status });

export const stripeError = (
  status: number,
  error: Readonly<Record<string, unknown>> = {}
): Response =>
  stripeAnswer(status, {
    error: { message: "Refused", type: "invalid_request_error", ...error },
  });

/** Plays the Stripe API in place of the global `fetch`; no network. */
export class StripeApiStub {
  readonly requests: StripeRequest[] = [];
  private readonly programmed: {
    readonly answer: Answer;
    readonly method: string;
  }[] = [];
  private readonly statuses = new Map<string, string>([
    [STRIPE_IDS.active, "active"],
    [STRIPE_IDS.canceled, "canceled"],
  ]);

  /** The next request with `method` gets `answer`, once per call of this. */
  answerNext(method: string, answer: Answer): void {
    this.programmed.push({ answer, method });
  }

  get changes(): StripeRequest[] {
    return this.requests.filter(({ method }) => method !== "GET");
  }

  readonly fetch = async (
    url: string,
    init: RequestInit = {}
  ): Promise<Response> => {
    init.signal?.throwIfAborted();
    const { pathname } = new URL(url);
    const method = init.method ?? "GET";
    this.requests.push({
      body: new URLSearchParams(String(init.body ?? "")),
      headers: new Headers(init.headers),
      method,
      path: pathname,
    });
    const index = this.programmed.findIndex((item) => item.method === method);
    const [programmed] = index < 0 ? [] : this.programmed.splice(index, 1);
    return programmed === undefined
      ? this.answer(method, pathname)
      : await programmed.answer();
  };

  private answer(method: string, path: string): Response {
    if (path === "/v1/checkout/sessions") {
      return stripeAnswer(200, {
        id: "cs_test",
        object: "checkout.session",
        url: "https://checkout.stripe.com/c/pay/cs_test",
      });
    }
    const id = path.replace("/v1/subscriptions/", "");
    const status = this.statuses.get(id);
    // Stripe answers 404 when deleting one that is already canceled.
    if (
      status === undefined ||
      (method === "DELETE" && status === "canceled")
    ) {
      return stripeError(404, { code: "resource_missing", param: "id" });
    }
    if (method === "DELETE") {
      this.statuses.set(id, "canceled");
    }
    return stripeAnswer(
      200,
      stripeSubscription(id, this.statuses.get(id) ?? status)
    );
  }
}
