import { Global, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";
import { ResilienceModule } from "@/shared/infra/resilience/resilience.module";
import { CHECKOUT_INPUT } from "@/test/contracts/payment-gateway.contract";
import { PaymentProviderNotConfiguredError } from "./contracts/payment.errors";
import { PaymentGatewayFactory } from "./factories/payment-gateway.factory";
import { PaymentIntegrationModule } from "./payment-integration.module";
import { AsaasPaymentAdapter } from "./providers/asaas/asaas-payment.adapter";
import { StripePaymentAdapter } from "./providers/stripe/stripe-payment.adapter";

const CALLS_TO_OPEN_CIRCUIT = 5;

@Global()
@Module({
  exports: [EnvService, LogContextPort, MetricsRegistry, ROOT_LOGGER],
  providers: [
    EnvService,
    MetricsRegistry,
    { provide: LogContextPort, useValue: { set: () => undefined } },
    { provide: ROOT_LOGGER, useValue: pino({ level: "silent" }) },
  ],
})
class TestEnvModule {}

const createModule = async (values: Partial<Env> = {}) => {
  const moduleRef = await Test.createTestingModule({
    imports: [TestEnvModule, ResilienceModule, PaymentIntegrationModule],
  })
    .overrideProvider(EnvService)
    .useValue(
      new EnvService({
        APP_SLUG: "acme",
        CORS_ORIGINS: [] as string[],
        JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
        ...values,
      } as Env)
    )
    .compile();
  await moduleRef.init();
  return moduleRef;
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("PaymentIntegrationModule boots without any payment credential", async () => {
  const moduleRef = await createModule();

  const { value } = moduleRef.get(PaymentGatewayFactory).resolve("stripe");

  expect(value).toBeInstanceOf(PaymentProviderNotConfiguredError);
  await moduleRef.close();
});

it("PaymentIntegrationModule gives the Stripe adapter when configured", async () => {
  const moduleRef = await createModule({
    STRIPE_SECRET_KEY: "unit-key",
    STRIPE_WEBHOOK_SECRET: "whsec_unit",
  });

  const { value } = moduleRef.get(PaymentGatewayFactory).resolve("stripe");

  expect(value).toBeInstanceOf(StripePaymentAdapter);
  await moduleRef.close();
});

it("PaymentIntegrationModule keeps giving Asaas while its circuit is open", async () => {
  const moduleRef = await createModule({
    ASAAS_API_KEY: "unit-key",
    ASAAS_BASE_URL: "https://api.asaas.test/v3",
    ASAAS_WEBHOOK_TOKEN: "unit-token",
    STRIPE_SECRET_KEY: "unit-key",
    STRIPE_WEBHOOK_SECRET: "whsec_unit",
  });
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
  const factory = moduleRef.get(PaymentGatewayFactory);
  const asaas = moduleRef.get(AsaasPaymentAdapter);
  const charge = async () => {
    const failure = asaas
      .createCheckoutSession(CHECKOUT_INPUT)
      .catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    return await failure;
  };
  await Promise.all(Array.from({ length: CALLS_TO_OPEN_CIRCUIT }, charge));

  expect(await charge()).toMatchObject({
    integration: "payment.asaas",
    reason: "circuit_open",
  });
  expect(factory.resolve("asaas").value).toBe(asaas);
  await moduleRef.close();
});
