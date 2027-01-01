import { Module } from "@nestjs/common";
import type { PaymentGateway } from "./contracts/payment.gateway";
import {
  PAYMENT_GATEWAYS,
  PaymentGatewayFactory,
} from "./factories/payment-gateway.factory";

/** The adapters arrive in T5.04b (Stripe) and T5.05 (Asaas). */
const GATEWAYS: readonly PaymentGateway[] = [];

/**
 * Payment providers (T5.04a). Not global: the module that needs the factory
 * imports it. Needs `EnvModule`.
 */
@Module({
  exports: [PaymentGatewayFactory],
  providers: [
    PaymentGatewayFactory,
    { provide: PAYMENT_GATEWAYS, useValue: GATEWAYS },
  ],
})
export class PaymentIntegrationModule {}
