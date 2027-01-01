import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InvalidWebhookSignatureError,
  PaymentConfigurationError,
  PaymentRejectedError,
} from "@/integrations/payment/contracts/payment.errors";
import type { PaymentGateway } from "@/integrations/payment/contracts/payment.gateway";
import type { LogContextPort } from "@/shared/application/logging/log-context.port";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";
import { ResilienceMetrics } from "@/shared/infra/resilience/resilience.metrics";
import { ResilienceRegistry } from "@/shared/infra/resilience/resilience.registry";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";
import {
  CHECKOUT_INPUT,
  describePaymentGatewayContract,
} from "@/test/contracts/payment-gateway.contract";
import {
  STRIPE_EVENTS,
  STRIPE_IDS,
  StripeApiStub,
  signStripeWebhook,
  stripeAnswer,
  stripeError,
  stripeSubscription,
} from "@/test/support/stripe-api";
import { StripePaymentAdapter } from "./stripe-payment.adapter";

const WEBHOOK_SECRET = "whsec_unit";
const MINUTE_MS = 60_000;
const POLICY_ATTEMPTS = 4;

const envWith = (values: Partial<Env>) =>
  new EnvService({
    APP_SLUG: "acme",
    CORS_ORIGINS: [] as string[],
    JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
    ...values,
  } as Env);

const env = envWith({
  STRIPE_SECRET_KEY: "unit-key",
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
});

const UPDATE = {
  externalSubscriptionId: STRIPE_IDS.active,
  idempotencyKey: "update-1",
  newAmountCents: 49_900,
  newBillingInterval: "YEARLY",
  newExternalPriceId: "price-pro-yearly",
  newPlanCode: "pro_yearly",
  prorationAmountCents: 123,
  quantity: 2,
} as const;
const CANCEL_NOW = {
  externalSubscriptionId: STRIPE_IDS.active,
  idempotencyKey: "cancel-1",
  immediately: true,
};
const SCHEDULE = { ...CANCEL_NOW, immediately: false };
const REACTIVATE = {
  externalSubscriptionId: STRIPE_IDS.active,
  idempotencyKey: "reactivate-1",
};

type Operation = (
  gateway: PaymentGateway,
  signal?: AbortSignal
) => Promise<unknown>;

const OPERATIONS: [string, string, Operation][] = [
  [
    "createCheckoutSession",
    CHECKOUT_INPUT.idempotencyKey,
    (gateway, signal) => gateway.createCheckoutSession(CHECKOUT_INPUT, signal),
  ],
  [
    "updateSubscriptionPlan",
    UPDATE.idempotencyKey,
    (gateway, signal) => gateway.updateSubscriptionPlan(UPDATE, signal),
  ],
  [
    "cancelSubscription",
    SCHEDULE.idempotencyKey,
    (gateway, signal) => gateway.cancelSubscription(SCHEDULE, signal),
  ],
  [
    "reactivateSubscription",
    REACTIVATE.idempotencyKey,
    (gateway, signal) => gateway.reactivateSubscription(REACTIVATE, signal),
  ],
];

let api: StripeApiStub;
let adapter: StripePaymentAdapter;
let logContext: { set: ReturnType<typeof vi.fn<LogContextPort["set"]>> };

beforeEach(() => {
  api = new StripeApiStub();
  vi.stubGlobal("fetch", api.fetch);
  logContext = { set: vi.fn<LogContextPort["set"]>() };
  adapter = new StripePaymentAdapter(env, logContext);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describePaymentGatewayContract("StripePaymentAdapter", () => ({
  activeSubscriptionId: STRIPE_IDS.active,
  canceledSubscriptionId: STRIPE_IDS.canceled,
  gateway: adapter,
  rejectNextCheckout: () => api.answerNext("POST", () => stripeError(400)),
  unknownSubscriptionId: STRIPE_IDS.unknown,
  webhooks: {
    IGNORED: signStripeWebhook(STRIPE_EVENTS.IGNORED, WEBHOOK_SECRET),
    INVOICE_PAID: signStripeWebhook(STRIPE_EVENTS.INVOICE_PAID, WEBHOOK_SECRET),
    INVOICE_PAYMENT_FAILED: signStripeWebhook(
      STRIPE_EVENTS.INVOICE_PAYMENT_FAILED,
      WEBHOOK_SECRET
    ),
    SUBSCRIPTION_ENDED: signStripeWebhook(
      STRIPE_EVENTS.SUBSCRIPTION_ENDED,
      WEBHOOK_SECRET
    ),
  },
}));

describe("StripePaymentAdapter requests", () => {
  it("creates the checkout with the metadata on the subscription", async () => {
    await adapter.createCheckoutSession(CHECKOUT_INPUT);

    const [request] = api.requests;
    expect(Object.fromEntries(request?.body ?? [])).toEqual({
      cancel_url: CHECKOUT_INPUT.cancelUrl,
      client_reference_id: CHECKOUT_INPUT.organizationId,
      currency: "brl",
      "line_items[0][price]": "price-pro-monthly",
      "line_items[0][quantity]": "1",
      mode: "subscription",
      "subscription_data[description]": "Pro plan",
      "subscription_data[metadata][organizationId]":
        CHECKOUT_INPUT.organizationId,
      "subscription_data[metadata][planCode]": "pro_monthly",
      success_url: CHECKOUT_INPUT.successUrl,
    });
    expect(request?.headers.get("stripe-version")).toBe("2026-12-16.endive");
    expect(request?.headers.get("authorization")).toBe("Bearer unit-key");
  });

  it("changes the plan charging now, or not at all", async () => {
    await adapter.updateSubscriptionPlan(UPDATE);

    expect(api.changes).toHaveLength(1);
    expect(Object.fromEntries(api.changes[0]?.body ?? [])).toEqual({
      "items[0][id]": STRIPE_IDS.item,
      "items[0][price]": "price-pro-yearly",
      "items[0][quantity]": "2",
      "metadata[planCode]": "pro_yearly",
      payment_behavior: "error_if_incomplete",
      proration_behavior: "always_invoice",
    });
  });

  it("schedules, undoes and applies a cancellation", async () => {
    await adapter.cancelSubscription(SCHEDULE);
    await adapter.reactivateSubscription(REACTIVATE);
    await adapter.cancelSubscription(CANCEL_NOW);

    expect(
      api.changes.map(({ body, method }) => [method, body.toString()])
    ).toEqual([
      ["POST", "cancel_at_period_end=true"],
      ["POST", "cancel_at_period_end=false"],
      ["DELETE", ""],
    ]);
  });

  it("does not change the plan of a canceled subscription", async () => {
    const result = await adapter.updateSubscriptionPlan({
      ...UPDATE,
      externalSubscriptionId: STRIPE_IDS.canceled,
    });

    expect(result.value).toBeInstanceOf(PaymentRejectedError);
    expect(api.changes).toEqual([]);
  });

  it("takes one canceled between the read and the cancel as done", async () => {
    api.answerNext("DELETE", () => stripeError(404));

    const result = await adapter.cancelSubscription(CANCEL_NOW);

    expect(result.isRight()).toBe(true);
  });

  it("does not take another failure of the cancel as done", async () => {
    api.answerNext("DELETE", () => stripeError(500));

    await expect(adapter.cancelSubscription(CANCEL_NOW)).rejects.toBeInstanceOf(
      TransientIntegrationError
    );
  });

  it("fails on a subscription without items", async () => {
    api.answerNext("GET", () =>
      stripeAnswer(200, {
        ...stripeSubscription(STRIPE_IDS.active),
        items: { data: [] },
      })
    );

    await expect(adapter.updateSubscriptionPlan(UPDATE)).rejects.toThrow(
      "without items"
    );
  });
});

describe("StripePaymentAdapter configuration", () => {
  it("fails for a plan without a price, with no request", async () => {
    await expect(
      adapter.createCheckoutSession({
        ...CHECKOUT_INPUT,
        externalPriceId: null,
      })
    ).rejects.toBeInstanceOf(PaymentConfigurationError);
    await expect(
      adapter.updateSubscriptionPlan({ ...UPDATE, newExternalPriceId: null })
    ).rejects.toBeInstanceOf(PaymentConfigurationError);
    expect(api.requests).toEqual([]);
  });

  it("is built without credentials, and only fails when used", async () => {
    const unconfigured = new StripePaymentAdapter(envWith({}), logContext);

    await expect(
      unconfigured.createCheckoutSession(CHECKOUT_INPUT)
    ).rejects.toThrow("STRIPE_SECRET_KEY");
    await expect(
      unconfigured.verifyAndParseWebhook(
        signStripeWebhook(STRIPE_EVENTS.IGNORED, WEBHOOK_SECRET)
      )
    ).rejects.toThrow("STRIPE_WEBHOOK_SECRET");
  });
});

describe("StripePaymentAdapter failures", () => {
  it.each([
    [429, {}, "rate_limited"],
    [400, { code: "rate_limit" }, "rate_limited"],
    [500, {}, "server_error"],
    [503, {}, "server_error"],
    [409, { type: "idempotency_error" }, "server_error"],
  ])("takes %i %o as transient", async (status, error, failure) => {
    api.answerNext("POST", () => stripeError(status, error));

    await expect(
      adapter.createCheckoutSession(CHECKOUT_INPUT)
    ).rejects.toMatchObject({ failure, name: "TransientIntegrationError" });
    expect(api.requests).toHaveLength(1);
  });

  it("takes a closed connection as transient, without a retry", async () => {
    api.answerNext("POST", () => {
      // As the `fetch` of Node does it: the code is in the cause.
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
      });
    });

    await expect(
      adapter.createCheckoutSession(CHECKOUT_INPUT)
    ).rejects.toMatchObject({
      failure: "network",
      name: "TransientIntegrationError",
    });
    expect(api.requests).toHaveLength(1);
  });

  it.each([
    ["a declined card", 402, { code: "card_declined", type: "card_error" }],
    ["an invalid request", 400, { code: "parameter_invalid_empty" }],
  ])("returns PaymentRejectedError for %s", async (_, status, error) => {
    api.answerNext("POST", () => stripeError(status, error));

    const result = await adapter.updateSubscriptionPlan(UPDATE);

    expect(result.value).toBeInstanceOf(PaymentRejectedError);
    expect(api.changes).toHaveLength(1);
  });

  it("logs why Stripe refused, without its message", async () => {
    api.answerNext("POST", () =>
      stripeError(402, {
        code: "card_declined",
        decline_code: "insufficient_funds",
        type: "card_error",
      })
    );

    await adapter.updateSubscriptionPlan(UPDATE);

    expect(logContext.set.mock.calls).toEqual([
      [
        {
          paymentRejection: {
            declineCode: "insufficient_funds",
            param: undefined,
            reason: "card_declined",
            requestId: "req_test",
          },
        },
      ],
    ]);
  });

  it.each([
    [
      "the checkout",
      400,
      "line_items[0][price]",
      () => adapter.createCheckoutSession(CHECKOUT_INPUT),
    ],
    [
      "the plan change",
      400,
      "items[0][price]",
      () => adapter.updateSubscriptionPlan(UPDATE),
    ],
    [
      "the plan change, as a 404",
      404,
      "items[0][price]",
      () => adapter.updateSubscriptionPlan(UPDATE),
    ],
  ])(
    "fails on a price missing in Stripe in %s",
    async (_, status, param, run) => {
      api.answerNext("POST", () =>
        stripeError(status, { code: "resource_missing", param })
      );

      const result = run();

      await expect(result).rejects.toBeInstanceOf(PaymentConfigurationError);
      await expect(result).rejects.toThrow(param);
      expect(logContext.set).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["a refused key", 401, {}],
    ["a missing permission", 403, {}],
    ["a key used with other data", 400, { type: "idempotency_error" }],
  ])("throws PaymentConfigurationError for %s", async (_, status, error) => {
    api.answerNext("POST", () => stripeError(status, error));

    await expect(
      adapter.createCheckoutSession(CHECKOUT_INPUT)
    ).rejects.toBeInstanceOf(PaymentConfigurationError);
  });
});

describe("StripePaymentAdapter under the policy", () => {
  it.each(OPERATIONS)(
    "%s sends the same idempotencyKey in every attempt",
    async (operation, idempotencyKey, run) => {
      // Before the fake timers: the interval of its metrics never ends.
      const registry = new ResilienceRegistry(
        new ResilienceMetrics(new MetricsRegistry(env)),
        pino({ level: "silent" })
      );
      vi.useFakeTimers();
      for (let attempt = 1; attempt < POLICY_ATTEMPTS; attempt += 1) {
        api.answerNext("POST", () => stripeError(500));
      }

      const result = registry.execute("payment.stripe", operation, (signal) =>
        run(adapter, signal)
      );
      await vi.runAllTimersAsync();
      await result;

      expect(
        api.changes.map(({ headers }) => headers.get("idempotency-key"))
      ).toEqual(Array.from({ length: POLICY_ATTEMPTS }, () => idempotencyKey));
    }
  );

  it.each(OPERATIONS)(
    "%s cancels its request when the signal aborts",
    async (_, __, run) => {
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
      await vi.waitFor(() => expect(requestSignal?.aborted).toBe(false));
      controller.abort();

      await expect(result).rejects.toBe(controller.signal.reason);
      expect(requestSignal?.aborted).toBe(true);
    }
  );
});

describe("StripePaymentAdapter webhooks", () => {
  const event = STRIPE_EVENTS.INVOICE_PAID;
  const signed = () => signStripeWebhook(event, WEBHOOK_SECRET);

  it.each([
    ["another secret", () => signStripeWebhook(event, "whsec_other")],
    [
      "a changed body",
      () => ({
        ...signed(),
        rawBody: Buffer.from(JSON.stringify(event).replace("4990", "1")),
      }),
    ],
    [
      "an old timestamp",
      () =>
        signStripeWebhook(event, WEBHOOK_SECRET, Date.now() - 6 * MINUTE_MS),
    ],
  ])("refuses %s", async (_, webhook) => {
    const result = await adapter.verifyAndParseWebhook(webhook());

    expect(result.value).toBeInstanceOf(InvalidWebhookSignatureError);
  });

  it("makes no request", async () => {
    await adapter.verifyAndParseWebhook(signed());

    expect(api.requests).toEqual([]);
  });
});
