import { Module } from "@nestjs/common";
import type { PaymentGateway } from "./contracts/payment.gateway";
import {
  PAYMENT_GATEWAYS,
  PaymentGatewayFactory,
} from "./factories/payment-gateway.factory";
import { StripePaymentAdapter } from "./providers/stripe/stripe-payment.adapter";

/**
 * Payment providers (T5.04a, T5.04b). Not global: the module that needs the factory
 * imports it. Needs `EnvModule` and `LoggingModule`.
 */
@Module({
  exports: [PaymentGatewayFactory],
  providers: [
    PaymentGatewayFactory,
    StripePaymentAdapter,
    {
      inject: [StripePaymentAdapter],
      provide: PAYMENT_GATEWAYS,
      // The Asaas one arrives in T5.05.
      useFactory: (...gateways: PaymentGateway[]) => gateways,
    },
  ],
})
export class PaymentIntegrationModule {}
