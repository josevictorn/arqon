import { Module } from "@nestjs/common";
import type { PaymentGateway } from "./contracts/payment.gateway";
import {
  PAYMENT_GATEWAYS,
  PaymentGatewayFactory,
} from "./factories/payment-gateway.factory";
import { AsaasPaymentAdapter } from "./providers/asaas/asaas-payment.adapter";
import { StripePaymentAdapter } from "./providers/stripe/stripe-payment.adapter";

/**
 * Payment providers (T5.04a, T5.04b, T5.05). Not global: the module that needs the factory
 * imports it. Needs `EnvModule` and `LoggingModule`.
 */
@Module({
  exports: [PaymentGatewayFactory],
  providers: [
    PaymentGatewayFactory,
    StripePaymentAdapter,
    AsaasPaymentAdapter,
    {
      inject: [StripePaymentAdapter, AsaasPaymentAdapter],
      provide: PAYMENT_GATEWAYS,
      useFactory: (...gateways: PaymentGateway[]) => gateways,
    },
  ],
})
export class PaymentIntegrationModule {}
