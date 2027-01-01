/**
 * Answers and events in the format of the Asaas API v3, with made-up data and
 * only the fields that matter. They come from the documentation: no one has
 * compared them with the sandbox yet (T5.05).
 */

const ORGANIZATION_ID = "0192f0c1-2d3e-7a4b-8c5d-6e7f8091a2b3";

const PATH_SEPARATORS = /[/?]/u;

export const ASAAS_BASE_URL = "https://api.asaas.test/v3";
export const ASAAS_REFERENCE = `${ORGANIZATION_ID}:MONTHLY:pro_monthly`;

export const ASAAS_IDS = {
  active: "sub_active",
  canceled: "sub_canceled",
  customer: "cus_test",
  paid: "pay_paid",
  pending: "pay_pending",
  unknown: "sub_unknown",
} as const;

export const asaasSubscription = (id: string = ASAAS_IDS.active) => ({
  customer: ASAAS_IDS.customer,
  cycle: "MONTHLY",
  deleted: false,
  externalReference: ASAAS_REFERENCE as string | null,
  id,
  nextDueDate: "2026-04-10" as string | null,
  object: "subscription",
  status: "ACTIVE",
  value: 49.9,
});

export const asaasPayment = (id: string = ASAAS_IDS.paid) => ({
  billingType: "CREDIT_CARD",
  customer: ASAAS_IDS.customer,
  deleted: false,
  dueDate: "2026-02-10",
  externalReference: ASAAS_REFERENCE as string | null,
  id,
  invoiceUrl: "https://www.asaas.com/i/test" as string | null,
  object: "payment",
  status: "CONFIRMED",
  subscription: ASAAS_IDS.active as string | null,
  value: 49.9,
});

export const asaasEvent = (event: string, resource: object) => ({
  dateCreated: "2026-02-10 22:45:03",
  event,
  id: `evt_${event}&1`,
  ...resource,
});

export const ASAAS_EVENTS = {
  IGNORED: asaasEvent("PAYMENT_CREATED", { payment: asaasPayment() }),
  INVOICE_PAID: asaasEvent("PAYMENT_CONFIRMED", { payment: asaasPayment() }),
  INVOICE_PAYMENT_FAILED: asaasEvent("PAYMENT_OVERDUE", {
    payment: { ...asaasPayment(), status: "OVERDUE" },
  }),
  SUBSCRIPTION_ENDED: asaasEvent("SUBSCRIPTION_DELETED", {
    subscription: { ...asaasSubscription(), deleted: true },
  }),
};

/** Asaas only sends the token: nothing depends on the body. */
export const asaasWebhook = (event: object, token: string) => ({
  rawBody: Buffer.from(JSON.stringify(event)),
  signatureHeader: token,
});

export const asaasError = (
  status: number,
  code = "invalid_object",
  headers: Readonly<Record<string, string>> = {}
): Response =>
  Response.json(
    { errors: [{ code, description: "Refused" }] },
    { headers, status }
  );

export interface AsaasRequest {
  readonly body: unknown;
  readonly headers: Headers;
  readonly method: string;
  /** With the query, without the base URL. */
  readonly path: string;
}

type Answer = () => Promise<Response> | Response;

/** Plays the Asaas API in place of the global `fetch`; no network. */
export class AsaasApiStub {
  readonly requests: AsaasRequest[] = [];
  readonly subscriptions = new Map<
    string,
    ReturnType<typeof asaasSubscription>
  >([
    [ASAAS_IDS.active, asaasSubscription()],
    [
      ASAAS_IDS.canceled,
      { ...asaasSubscription(ASAAS_IDS.canceled), deleted: true },
    ],
  ]);
  /** Those of the active subscription. */
  payments = [
    asaasPayment(),
    {
      ...asaasPayment(ASAAS_IDS.pending),
      dueDate: "2026-03-10",
      status: "PENDING",
    },
  ];
  private readonly programmed: {
    readonly answer: Answer;
    readonly method: string;
  }[] = [];

  /** The next request with `method` gets `answer`, once per call of this. */
  answerNext(method: string, answer: Answer): void {
    this.programmed.push({ answer, method });
  }

  /** `METHOD path` and body of each request that is not a read. */
  get changes(): [string, unknown][] {
    return this.requests
      .filter(({ method }) => method !== "GET")
      .map(({ body, method, path }) => [`${method} ${path}`, body]);
  }

  readonly fetch = async (
    url: string,
    init: RequestInit = {}
  ): Promise<Response> => {
    init.signal?.throwIfAborted();
    const method = init.method ?? "GET";
    const path = url.replace(ASAAS_BASE_URL, "");
    const body: unknown =
      typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    this.requests.push({
      body,
      headers: new Headers(init.headers),
      method,
      path,
    });
    const index = this.programmed.findIndex((item) => item.method === method);
    const [programmed] = index < 0 ? [] : this.programmed.splice(index, 1);
    return programmed === undefined
      ? this.answer(method, path, body)
      : await programmed.answer();
  };

  private answer(method: string, path: string, body: unknown): Response {
    const [, resource, id = "", child] = path.split(PATH_SEPARATORS);
    if (resource === "checkouts") {
      return Response.json({
        id: "checkout-test",
        link: "https://sandbox.asaas.com/checkoutSession/show/checkout-test",
      });
    }
    if (resource === "payments") {
      const isKnown = this.payments.some((payment) => payment.id === id);
      this.payments = this.payments.filter((payment) => payment.id !== id);
      return isKnown
        ? Response.json({ deleted: true, id })
        : asaasError(404, "not_found");
    }
    const subscription = this.subscriptions.get(id);
    if (subscription === undefined) {
      return asaasError(404, "not_found");
    }
    if (child === "payments") {
      return Response.json({ data: this.payments, hasMore: false });
    }
    const changed =
      method === "DELETE"
        ? { ...subscription, deleted: true }
        : { ...subscription, ...(body as object | undefined) };
    this.subscriptions.set(id, changed);
    return Response.json(changed);
  }
}
