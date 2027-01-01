import { describe, expect, it } from "vitest";
import { PaymentProviderNotConfiguredError } from "@/integrations/payment/contracts/payment.errors";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { FakePaymentGateway } from "@/test/fakes/fake-payment-gateway";
import { PaymentGatewayFactory } from "./payment-gateway.factory";

const STRIPE_ENV = {
  STRIPE_SECRET_KEY: "stripe-key",
  STRIPE_WEBHOOK_SECRET: "stripe-webhook",
};
const ASAAS_ENV = {
  ASAAS_API_KEY: "asaas-key",
  ASAAS_BASE_URL: "https://api.asaas.test/v3",
  ASAAS_WEBHOOK_TOKEN: "asaas-token",
};

const envWith = (payment: Partial<Env>): EnvService =>
  new EnvService({
    CORS_ORIGINS: [] as string[],
    JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
    PAYMENT_DEFAULT_PROVIDER: "stripe",
    ...payment,
  } as Env);

const stripe = new FakePaymentGateway({ provider: "stripe" });
const asaas = new FakePaymentGateway({ provider: "asaas" });

describe("PaymentGatewayFactory", () => {
  it("gives the provider asked for, not the default one", () => {
    const factory = new PaymentGatewayFactory(
      [stripe, asaas],
      envWith({ ...STRIPE_ENV, ...ASAAS_ENV })
    );

    expect(factory.resolve("stripe").value).toBe(stripe);
    expect(factory.resolve("asaas").value).toBe(asaas);
  });

  it.each(["ASAAS_API_KEY", "ASAAS_BASE_URL", "ASAAS_WEBHOOK_TOKEN"] as const)(
    "does not fall back to the other provider without %s",
    (key) => {
      const factory = new PaymentGatewayFactory(
        [stripe, asaas],
        envWith({ ...STRIPE_ENV, ...ASAAS_ENV, [key]: undefined })
      );

      const { value } = factory.resolve("asaas");

      expect(value).toBeInstanceOf(PaymentProviderNotConfiguredError);
      expect(value).toMatchObject({ args: { provider: "asaas" } });
    }
  );

  it("returns Left for a provider without an adapter", () => {
    const factory = new PaymentGatewayFactory([asaas], envWith(STRIPE_ENV));

    expect(factory.resolve("stripe").value).toBeInstanceOf(
      PaymentProviderNotConfiguredError
    );
  });
});
