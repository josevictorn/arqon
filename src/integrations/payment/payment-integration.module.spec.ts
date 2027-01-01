import { Global, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { expect, it } from "vitest";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { PaymentProviderNotConfiguredError } from "./contracts/payment.errors";
import { PaymentGatewayFactory } from "./factories/payment-gateway.factory";
import { PaymentIntegrationModule } from "./payment-integration.module";

const env = new EnvService({
  CORS_ORIGINS: [] as string[],
  JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
} as Env);

@Global()
@Module({
  exports: [EnvService],
  providers: [{ provide: EnvService, useValue: env }],
})
class TestEnvModule {}

it("PaymentIntegrationModule boots without any payment credential", async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [TestEnvModule, PaymentIntegrationModule],
  }).compile();
  await moduleRef.init();

  const { value } = moduleRef.get(PaymentGatewayFactory).resolve("stripe");

  expect(value).toBeInstanceOf(PaymentProviderNotConfiguredError);
  await moduleRef.close();
});
