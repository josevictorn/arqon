import { createHash, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
  ExternalSubscriptionNotFoundError,
  InvalidWebhookSignatureError,
  PaymentConfigurationError,
  PaymentRejectedError,
  UnsupportedCurrencyError,
} from "@/integrations/payment/contracts/payment.errors";
import {
  type CancelSubscriptionInput,
  type CheckoutSession,
  type CreateCheckoutSessionInput,
  PaymentGateway,
  type ReactivateSubscriptionInput,
  type UpdateSubscriptionPlanInput,
  type VerifyWebhookInput,
} from "@/integrations/payment/contracts/payment.gateway";
import type { NormalizedPaymentWebhookEvent } from "@/integrations/payment/contracts/payment-webhook-event";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import { type Either, left, right } from "@/shared/core/logic/either";
import type { PAYMENT_PROVIDER_ENV } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { Resilient } from "@/shared/infra/resilience/resilient.decorator";
import { AsaasAclMapper } from "./asaas-acl.mapper";
import {
  type AsaasPayment,
  type AsaasSubscription,
  asaasCheckoutSchema,
  asaasDeletedSchema,
  asaasPaymentListSchema,
  asaasSubscriptionSchema,
} from "./asaas-api.schemas";
import { AsaasClient, AsaasRejectionError } from "./asaas-client";

type ChangeResult = Either<
  ExternalSubscriptionNotFoundError | PaymentRejectedError,
  void
>;

const NOT_FOUND = 404;

const isNotFound = (error: unknown): boolean =>
  error instanceof AsaasRejectionError && error.status === NOT_FOUND;

const subscriptionPath = (id: string): string =>
  `/subscriptions/${encodeURIComponent(id)}`;

const sha256 = (value: string): Buffer =>
  createHash("sha256").update(value).digest();

/** In constant time; the digests have the same size for any input. */
const isSameToken = (received: string, expected: string): boolean =>
  timingSafeEqual(sha256(received), sha256(expected));

/**
 * `PaymentGateway` over the Asaas API (T5.05, ADR-0043). Asaas has no
 * idempotency key, so `idempotencyKey` is not sent: each change reads the
 * current state and can run again.
 */
@Injectable()
export class AsaasPaymentAdapter extends PaymentGateway {
  readonly provider = "asaas";

  constructor(
    private readonly env: EnvService,
    private readonly logContext: LogContextPort
  ) {
    super();
  }

  @Resilient("payment.asaas")
  async createCheckoutSession(
    input: CreateCheckoutSessionInput,
    signal?: AbortSignal
  ): Promise<
    Either<UnsupportedCurrencyError | PaymentRejectedError, CheckoutSession>
  > {
    if (input.currency !== "BRL") {
      return left(new UnsupportedCurrencyError(this.provider, input.currency));
    }
    try {
      const checkout = await this.createClient(signal).request(
        "POST",
        "/checkouts",
        asaasCheckoutSchema,
        AsaasAclMapper.toCheckoutRequest(input)
      );
      return right(AsaasAclMapper.toCheckoutSession(checkout));
    } catch (error) {
      if (isNotFound(error)) {
        throw new PaymentConfigurationError(
          "Asaas has no checkout at ASAAS_BASE_URL.",
          { cause: error }
        );
      }
      return left(this.toRejection(error));
    }
  }

  /**
   * The new price starts at the next charge, with no proration (ADR-0043):
   * `prorationAmountCents` is not used. The charges already created have the
   * old price, so they are removed and Asaas creates them again.
   */
  @Resilient("payment.asaas")
  async updateSubscriptionPlan(
    input: UpdateSubscriptionPlanInput,
    signal?: AbortSignal
  ): Promise<ChangeResult> {
    return await this.change(
      input.externalSubscriptionId,
      signal,
      async (client, subscription) => {
        if (AsaasAclMapper.isEnded(subscription)) {
          return left(new PaymentRejectedError());
        }
        const payments = await this.listPayments(client, subscription.id);
        const request = AsaasAclMapper.toPlanRequest(
          input,
          subscription,
          payments
        );
        // Before the removal: a refused change must leave all as it was.
        const updated = await client.request(
          "PUT",
          subscriptionPath(subscription.id),
          asaasSubscriptionSchema,
          request
        );
        if (updated.value !== request.value) {
          throw new PaymentConfigurationError(
            "Asaas did not apply the new value of the subscription."
          );
        }
        await this.removePending(client, payments);
        return right(undefined);
      }
    );
  }

  /**
   * Asaas cannot schedule a cancellation: `immediately: false` only stops the
   * charges. The billing must cancel it for real at the end of the period
   * (ADR-0043); until then, no `SUBSCRIPTION_ENDED` arrives.
   */
  @Resilient("payment.asaas")
  async cancelSubscription(
    input: CancelSubscriptionInput,
    signal?: AbortSignal
  ): Promise<ChangeResult> {
    return await this.change(
      input.externalSubscriptionId,
      signal,
      async (client, subscription) => {
        if (subscription.deleted === true) {
          return right(undefined);
        }
        if (input.immediately) {
          await this.remove(client, subscriptionPath(subscription.id));
          return right(undefined);
        }
        if (subscription.status === "ACTIVE") {
          await client.request(
            "PUT",
            subscriptionPath(subscription.id),
            asaasSubscriptionSchema,
            { status: "INACTIVE" }
          );
        }
        const payments = await this.listPayments(client, subscription.id);
        await this.removePending(client, payments);
        return right(undefined);
      }
    );
  }

  @Resilient("payment.asaas")
  async reactivateSubscription(
    input: ReactivateSubscriptionInput,
    signal?: AbortSignal
  ): Promise<ChangeResult> {
    return await this.change(
      input.externalSubscriptionId,
      signal,
      async (client, subscription) => {
        if (AsaasAclMapper.isEnded(subscription)) {
          return left(new PaymentRejectedError());
        }
        if (subscription.status === "ACTIVE") {
          return right(undefined);
        }
        const payments = await this.listPayments(client, subscription.id);
        await client.request(
          "PUT",
          subscriptionPath(subscription.id),
          asaasSubscriptionSchema,
          {
            nextDueDate: AsaasAclMapper.nextDueDate(subscription, payments),
            status: "ACTIVE",
          }
        );
        return right(undefined);
      }
    );
  }

  /** Asaas does not sign the body: the token is the only proof of origin. */
  async verifyAndParseWebhook(
    input: VerifyWebhookInput
  ): Promise<
    Either<InvalidWebhookSignatureError, NormalizedPaymentWebhookEvent>
  > {
    const token = this.setting("ASAAS_WEBHOOK_TOKEN");
    if (!isSameToken(input.signatureHeader, token)) {
      return await Promise.resolve(left(new InvalidWebhookSignatureError()));
    }
    const body: unknown = JSON.parse(input.rawBody.toString("utf8"));
    return right(AsaasAclMapper.toWebhookEvent(body));
  }

  /** Reads the subscription, then runs `apply` on it. */
  private async change(
    externalSubscriptionId: string,
    signal: AbortSignal | undefined,
    apply: (
      client: AsaasClient,
      subscription: AsaasSubscription
    ) => Promise<ChangeResult>
  ): Promise<ChangeResult> {
    try {
      const client = this.createClient(signal);
      const subscription = await client.request(
        "GET",
        subscriptionPath(externalSubscriptionId),
        asaasSubscriptionSchema
      );
      return await apply(client, subscription);
    } catch (error) {
      return left(
        isNotFound(error)
          ? new ExternalSubscriptionNotFoundError()
          : this.toRejection(error)
      );
    }
  }

  private async listPayments(
    client: AsaasClient,
    subscriptionId: string
  ): Promise<AsaasPayment[]> {
    const { data } = await client.request(
      "GET",
      `${subscriptionPath(subscriptionId)}/payments?limit=100`,
      asaasPaymentListSchema
    );
    return data;
  }

  private async removePending(
    client: AsaasClient,
    payments: readonly AsaasPayment[]
  ): Promise<void> {
    await Promise.all(
      AsaasAclMapper.pendingIds(payments).map((id) =>
        this.remove(client, `/payments/${encodeURIComponent(id)}`)
      )
    );
  }

  private async remove(client: AsaasClient, path: string): Promise<void> {
    try {
      await client.request("DELETE", path, asaasDeletedSchema);
    } catch (error) {
      // Removed since it was read, such as by an attempt that timed out.
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }

  /** The `Left` of a refused operation; throws any other failure again. */
  private toRejection(error: unknown): PaymentRejectedError {
    if (!(error instanceof AsaasRejectionError)) {
      throw error;
    }
    // The caller only sees a refusal: the cause goes to the canonical line.
    this.logContext.set({
      paymentRejection: { reason: error.codes.join(","), status: error.status },
    });
    return new PaymentRejectedError();
  }

  private createClient(signal: AbortSignal | undefined): AsaasClient {
    return new AsaasClient({
      apiKey: this.setting("ASAAS_API_KEY"),
      baseUrl: this.setting("ASAAS_BASE_URL"),
      signal,
      userAgent: this.env.get("APP_SLUG"),
    });
  }

  private setting(key: (typeof PAYMENT_PROVIDER_ENV)["asaas"][number]): string {
    const value = this.env.get(key);
    if (value === undefined) {
      throw new PaymentConfigurationError(`${key} is not set.`);
    }
    return value;
  }
}
