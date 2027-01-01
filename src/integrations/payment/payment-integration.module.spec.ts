import { Global, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { expect, it } from "vitest";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { PaymentProviderNotConfiguredError } from "./contracts/payment.errors";
import { PaymentGatewayFactory } from "./factories/payment-gateway.factory";
import { PaymentIntegrationModule } from "./payment-integration.module";
import { StripePaymentAdapter } from "./providers/stripe/stripe-payment.adapter";

@Global()
@Module({
  exports: [EnvService, LogContextPort],
  providers: [
    EnvService,
    { provide: LogContextPort, useValue: { set: () => undefined } },
  ],
})
class TestEnvModule {}

const createModule = async (values: Partial<Env> = {}) => {
  const moduleRef = await Test.createTestingModule({
    imports: [TestEnvModule, PaymentIntegrationModule],
  })
    .overrideProvider(EnvService)
    .useValue(
      new EnvService({
        CORS_ORIGINS: [] as string[],
        JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
        ...values,
      } as Env)
    )
    .compile();
  await moduleRef.init();
  return moduleRef;
};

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
