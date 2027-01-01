import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InvalidWebhookSignatureError,
  PaymentConfigurationError,
  PaymentRejectedError,
  UnsupportedCurrencyError,
} from "@/integrations/payment/contracts/payment.errors";
import type { PaymentGateway } from "@/integrations/payment/contracts/payment.gateway";
import type { LogContextPort } from "@/shared/application/logging/log-context.port";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";
import {
  CHECKOUT_INPUT,
  describePaymentGatewayContract,
} from "@/test/contracts/payment-gateway.contract";
import {
  ASAAS_BASE_URL,
  ASAAS_EVENTS,
  ASAAS_IDS,
  ASAAS_REFERENCE,
  AsaasApiStub,
  asaasError,
  asaasSubscription,
  asaasWebhook,
} from "@/test/support/asaas-api";
import { AsaasPaymentAdapter } from "./asaas-payment.adapter";

const TOKEN = "unit-webhook-token-with-32-chars-or-more";

const envWith = (values: Partial<Env>) =>
  new EnvService({
    APP_SLUG: "acme",
    CORS_ORIGINS: [] as string[],
    JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
    ...values,
  } as Env);

const UPDATE = {
  externalSubscriptionId: ASAAS_IDS.active,
  idempotencyKey: "update-1",
  newAmountCents: 49_900,
  newBillingInterval: "YEARLY",
  newExternalPriceId: null,
  newPlanCode: "pro_yearly",
  prorationAmountCents: 123,
  quantity: 2,
} as const;
const CANCEL_NOW = {
  externalSubscriptionId: ASAAS_IDS.active,
  idempotencyKey: "cancel-1",
  immediately: true,
};
const SCHEDULE = { ...CANCEL_NOW, immediately: false };
const REACTIVATE = {
  externalSubscriptionId: ASAAS_IDS.active,
  idempotencyKey: "reactivate-1",
};

const SUBSCRIPTION = `/subscriptions/${ASAAS_IDS.active}`;
const REMOVE_PENDING = [`DELETE /payments/${ASAAS_IDS.pending}`, undefined];
const YEARLY_PLAN = {
  cycle: "YEARLY",
  externalReference: ASAAS_REFERENCE.replace(
    "MONTHLY:pro_monthly",
    "YEARLY:pro_yearly"
  ),
  nextDueDate: "2026-03-10",
  value: 998,
};

let api: AsaasApiStub;
let adapter: AsaasPaymentAdapter;
let logContext: { set: ReturnType<typeof vi.fn<LogContextPort["set"]>> };

beforeEach(() => {
  vi.useFakeTimers({
    now: new Date("2026-02-20T12:00:00.000Z"),
    toFake: ["Date"],
  });
  api = new AsaasApiStub();
  vi.stubGlobal("fetch", api.fetch);
  logContext = { set: vi.fn<LogContextPort["set"]>() };
  adapter = new AsaasPaymentAdapter(
    envWith({
      ASAAS_API_KEY: "unit-key",
      ASAAS_BASE_URL,
      ASAAS_WEBHOOK_TOKEN: TOKEN,
    }),
    logContext
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describePaymentGatewayContract("AsaasPaymentAdapter", () => ({
  activeSubscriptionId: ASAAS_IDS.active,
  canceledSubscriptionId: ASAAS_IDS.canceled,
  gateway: adapter,
  rejectNextCheckout: () => api.answerNext("POST", () => asaasError(400)),
  unknownSubscriptionId: ASAAS_IDS.unknown,
  webhooks: {
    IGNORED: asaasWebhook(ASAAS_EVENTS.IGNORED, TOKEN),
    INVOICE_PAID: asaasWebhook(ASAAS_EVENTS.INVOICE_PAID, TOKEN),
    INVOICE_PAYMENT_FAILED: asaasWebhook(
      ASAAS_EVENTS.INVOICE_PAYMENT_FAILED,
      TOKEN
    ),
    SUBSCRIPTION_ENDED: asaasWebhook(ASAAS_EVENTS.SUBSCRIPTION_ENDED, TOKEN),
  },
}));

describe("AsaasPaymentAdapter checkout", () => {
  it("creates a recurring one, by card, with the reference", async () => {
    await adapter.createCheckoutSession(CHECKOUT_INPUT);

    expect(api.changes).toEqual([
      [
        "POST /checkouts",
        {
          billingTypes: ["CREDIT_CARD"],
          callback: {
            cancelUrl: CHECKOUT_INPUT.cancelUrl,
            successUrl: CHECKOUT_INPUT.successUrl,
          },
          chargeTypes: ["RECURRENT"],
          externalReference: ASAAS_REFERENCE,
          items: [
            {
              description: "Pro plan",
              name: "Pro plan",
              quantity: 1,
              value: 49.9,
            },
          ],
          subscription: { cycle: "MONTHLY", nextDueDate: "2026-02-20" },
        },
      ],
    ]);
    const headers = api.requests[0]?.headers;
    expect(headers?.get("access_token")).toBe("unit-key");
    expect(headers?.get("user-agent")).toBe("acme");
  });

  it("refuses USD with no request", async () => {
    const { value } = await adapter.createCheckoutSession({
      ...CHECKOUT_INPUT,
      currency: "USD",
    });

    expect(value).toBeInstanceOf(UnsupportedCurrencyError);
    expect(value).toMatchObject({
      args: { currency: "USD", provider: "asaas" },
    });
    expect(api.requests).toEqual([]);
  });
});

describe("AsaasPaymentAdapter subscription", () => {
  it("changes the plan from the next charge on", async () => {
    await adapter.updateSubscriptionPlan(UPDATE);

    expect(api.changes).toEqual([
      [`PUT ${SUBSCRIPTION}`, YEARLY_PLAN],
      REMOVE_PENDING,
    ]);
  });

  it("keeps the pending charge when the plan change is refused", async () => {
    api.answerNext("PUT", () => asaasError(400));

    const { value } = await adapter.updateSubscriptionPlan(UPDATE);

    expect(value).toBeInstanceOf(PaymentRejectedError);
    expect(api.changes).toHaveLength(1);
  });

  it("sends the same plan change when it runs again", async () => {
    api.answerNext("DELETE", () => asaasError(503));
    await expect(adapter.updateSubscriptionPlan(UPDATE)).rejects.toBeInstanceOf(
      TransientIntegrationError
    );

    await adapter.updateSubscriptionPlan(UPDATE);

    expect(api.changes.slice(2)).toEqual([
      [`PUT ${SUBSCRIPTION}`, YEARLY_PLAN],
      REMOVE_PENDING,
    ]);
  });

  it("fails when Asaas ignores the new value", async () => {
    api.answerNext("PUT", () => Response.json(asaasSubscription()));

    await expect(adapter.updateSubscriptionPlan(UPDATE)).rejects.toBeInstanceOf(
      PaymentConfigurationError
    );
  });

  it("does not change a subscription without the reference", async () => {
    api.subscriptions.set(ASAAS_IDS.active, {
      ...asaasSubscription(),
      externalReference: null,
    });

    await expect(adapter.updateSubscriptionPlan(UPDATE)).rejects.toBeInstanceOf(
      PaymentConfigurationError
    );
    expect(api.changes).toEqual([]);
  });

  it.each([{ deleted: true }, { status: "EXPIRED" }])(
    "does not change the plan of one that ended: %o",
    async (changes) => {
      api.subscriptions.set(ASAAS_IDS.active, {
        ...asaasSubscription(),
        ...changes,
      });

      const { value } = await adapter.updateSubscriptionPlan(UPDATE);

      expect(value).toBeInstanceOf(PaymentRejectedError);
      expect(api.changes).toEqual([]);
    }
  );

  it("stops the charges, and starts them again at the same date", async () => {
    await adapter.cancelSubscription(SCHEDULE);
    await adapter.cancelSubscription(SCHEDULE);
    await adapter.reactivateSubscription(REACTIVATE);
    await adapter.reactivateSubscription(REACTIVATE);

    expect(api.changes).toEqual([
      [`PUT ${SUBSCRIPTION}`, { status: "INACTIVE" }],
      REMOVE_PENDING,
      [`PUT ${SUBSCRIPTION}`, { nextDueDate: "2026-03-10", status: "ACTIVE" }],
    ]);
  });

  it("removes the subscription when canceled now, once", async () => {
    await adapter.cancelSubscription(CANCEL_NOW);
    await adapter.cancelSubscription(CANCEL_NOW);

    expect(api.changes).toEqual([[`DELETE ${SUBSCRIPTION}`, undefined]]);
  });

  it("takes one removed between the read and the cancel as done", async () => {
    api.answerNext("DELETE", () => asaasError(404));

    const result = await adapter.cancelSubscription(CANCEL_NOW);

    expect(result.isRight()).toBe(true);
  });
});

describe("AsaasPaymentAdapter failures", () => {
  it.each([
    [429, {}, "rate_limited"],
    [403, { "retry-after": "60" }, "rate_limited"],
    [500, {}, "server_error"],
    [503, {}, "server_error"],
  ])("takes %i %o as transient", async (status, headers, failure) => {
    api.answerNext("POST", () => asaasError(status, "error", headers));

    await expect(
      adapter.createCheckoutSession(CHECKOUT_INPUT)
    ).rejects.toMatchObject({ failure, name: "TransientIntegrationError" });
    expect(api.requests).toHaveLength(1);
  });

  it("takes a closed connection as transient, without a retry", async () => {
    api.answerNext("POST", () => {
      throw new TypeError("fetch failed");
    });

    await expect(
      adapter.createCheckoutSession(CHECKOUT_INPUT)
    ).rejects.toMatchObject({
      failure: "network",
      name: "TransientIntegrationError",
    });
    expect(api.requests).toHaveLength(1);
  });

  it.each([400, 409, 422])(
    "returns PaymentRejectedError for %i, with the reason in the log",
    async (status) => {
      api.answerNext("POST", () => asaasError(status));

      const { value } = await adapter.createCheckoutSession(CHECKOUT_INPUT);

      expect(value).toBeInstanceOf(PaymentRejectedError);
      expect(logContext.set.mock.calls).toEqual([
        [{ paymentRejection: { reason: "invalid_object", status } }],
      ]);
    }
  );

  it("takes a refusal that is not JSON as a refusal", async () => {
    api.answerNext("POST", () => new Response("<html>", { status: 400 }));

    const { value } = await adapter.createCheckoutSession(CHECKOUT_INPUT);

    expect(value).toBeInstanceOf(PaymentRejectedError);
  });

  it.each([401, 403, 404])(
    "throws PaymentConfigurationError for %i in the checkout",
    async (status) => {
      api.answerNext("POST", () => asaasError(status));

      await expect(
        adapter.createCheckoutSession(CHECKOUT_INPUT)
      ).rejects.toBeInstanceOf(PaymentConfigurationError);
    }
  );

  it("names the fields of an unexpected answer, never their values", async () => {
    api.answerNext("POST", () => Response.json({ id: "x", link: "secret" }));

    await expect(adapter.createCheckoutSession(CHECKOUT_INPUT)).rejects.toThrow(
      "Asaas gave an unexpected answer to POST (fields: link)."
    );
  });

  it("is built without credentials, and only fails when used", async () => {
    const unconfigured = new AsaasPaymentAdapter(envWith({}), logContext);

    await expect(
      unconfigured.createCheckoutSession(CHECKOUT_INPUT)
    ).rejects.toThrow("ASAAS_API_KEY");
    await expect(
      unconfigured.verifyAndParseWebhook(asaasWebhook({}, ""))
    ).rejects.toThrow("ASAAS_WEBHOOK_TOKEN");
  });
});

const OPERATIONS: [
  string,
  (gateway: PaymentGateway, signal: AbortSignal) => Promise<unknown>,
][] = [
  [
    "createCheckoutSession",
    (gateway, signal) => gateway.createCheckoutSession(CHECKOUT_INPUT, signal),
  ],
  [
    "updateSubscriptionPlan",
    (gateway, signal) => gateway.updateSubscriptionPlan(UPDATE, signal),
  ],
  [
    "cancelSubscription",
    (gateway, signal) => gateway.cancelSubscription(SCHEDULE, signal),
  ],
  [
    "reactivateSubscription",
    (gateway, signal) => gateway.reactivateSubscription(REACTIVATE, signal),
  ],
];

it.each(OPERATIONS)(
  "AsaasPaymentAdapter.%s cancels its request when the signal aborts",
  async (_, run) => {
    const controller = new AbortController();
    let requestSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      (_url: string, init: { readonly signal: AbortSignal }) => {
        requestSignal = init.signal;
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () =>
            reject(init.signal.reason)
          );
        });
      }
    );

    const result = run(adapter, controller.signal);
    controller.abort();

    await expect(result).rejects.toBe(controller.signal.reason);
    expect(requestSignal?.aborted).toBe(true);
  }
);

describe("AsaasPaymentAdapter webhooks", () => {
  it.each([
    ["no token", ""],
    ["a wrong token of the same size", "x".repeat(TOKEN.length)],
    ["a shorter token", TOKEN.slice(1)],
    ["a longer token", `${TOKEN}x`],
  ])("refuses %s, without the token in the error", async (_, token) => {
    const { value } = await adapter.verifyAndParseWebhook(
      asaasWebhook(ASAAS_EVENTS.INVOICE_PAID, token)
    );

    expect(value).toBeInstanceOf(InvalidWebhookSignatureError);
    expect(JSON.stringify(value)).not.toContain(TOKEN.slice(1));
  });

  it("makes no request", async () => {
    await adapter.verifyAndParseWebhook(
      asaasWebhook(ASAAS_EVENTS.INVOICE_PAID, TOKEN)
    );

    expect(api.requests).toEqual([]);
  });
});
