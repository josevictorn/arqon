# Spec Técnica — Módulo `billing` (Plans, Subscriptions, Invoices & Quotas)

> Fonte da verdade de **engenharia e modelo de domínio** do módulo `billing`. Derivada do [PRD aprovado (`./prd.md`)](./prd.md). Arquitetura técnica: [03-module-anatomy.md](../../architecture/03-module-anatomy.md), [04-cqrs-and-events.md](../../architecture/04-cqrs-and-events.md), [05-integrations-resilience.md](../../architecture/05-integrations-resilience.md).

- **Status:** ✅ Especificado
- **PRD:** [`./prd.md`](./prd.md)
- **Fase do roadmap:** F7
- **ADRs relevantes:** [0005](../../decisions/0005-biblioteca-de-resiliencia.md), [0009](../../decisions/0009-domain-events-e-unit-of-work.md), [0014](../../decisions/0014-identificadores-uuidv7.md), [0017](../../decisions/0017-isolamento-multi-tenant-rls.md), [0018](../../decisions/0018-taxonomia-eventos-billing-e-catalogo-planos.md), [0039](../../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md), [0043](../../decisions/0043-contrato-do-payment-gateway.md)

---

## 1. Modelo de Domínio (`src/modules/billing/domain/`)

> Regra inegociável: `domain/` é TypeScript puro (zero imports de NestJS, Prisma, Redis, SDKs do Stripe/Asaas ou Zod).

### 1.1. Catálogo Declarativo Customizável (`src/modules/billing/domain/catalog/plans.catalog.ts`)

O catálogo é a fonte única de verdade (*Code-First*) para planos, *quotas* numéricas e *feature flags* booleanas, permitindo ao desenvolvedor que adota o boilerplate customizar sua estrutura comercial em um único arquivo:

```typescript
// Tipos inferidos automaticamente a partir do catálogo configurado pelo desenvolvedor:
export type QuotaValue = number | 'unlimited'
export type PricingModel = 'FREE' | 'FLAT_RATE' // Extensível no futuro para 'PER_SEAT' | 'USAGE_BASED'
export type BillingInterval = 'MONTHLY' | 'YEARLY'
export type SupportedCurrency = 'BRL' | 'USD'

export interface PlanDefinition<
  TQuotas extends Record<string, QuotaValue> = DefaultPlanQuotas,
  TFeatures extends Record<string, boolean> = DefaultPlanFeatures,
> {
  code: string // ex.: 'free' | 'pro_monthly' | 'pro_yearly' | 'enterprise_monthly'
  name: string
  description: string
  isDefaultFree: boolean
  pricingModel: PricingModel
  billingInterval: BillingInterval
  prices: Record<SupportedCurrency, number> // centavos inteiros
  quotas: TQuotas
  features: TFeatures
  externalPriceIds?: Partial<Record<'stripe' | 'asaas', Partial<Record<SupportedCurrency, string>>>>
}

export interface DefaultPlanQuotas {
  max_members: QuotaValue
  rate_limit_rpm: number
  audit_log_retention_days: QuotaValue
}

export interface DefaultPlanFeatures {
  custom_roles: boolean
  audit_logs: boolean
  custom_domain: boolean
  priority_support: boolean
}
```

### 1.2. Aggregates, Entities, Value Objects, Factories e Domain Services

| Tipo | Nome | Identidade | Responsabilidade e Propriedades |
|---|---|---|---|
| **Aggregate Root** | `Subscription` | `UniqueEntityID` (UUIDv7) | Vínculo da organização (`organizationId` único) a um plano ativo.<br/>**Props:** `organizationId: UniqueEntityID`, `planId: UniqueEntityID`, `planCode: string`, `pricingModel: PricingModel`, `status: SubscriptionStatus`, `quantity: number` (default `1` em `FREE`/`FLAT_RATE`), `currency: SupportedCurrency`, `provider: 'stripe' \| 'asaas' \| null`, `externalCustomerId: string \| null`, `externalSubscriptionId: string \| null`, `currentPeriodStart: Date`, `currentPeriodEnd: Date \| null`, `cancelAtPeriodEnd: boolean`, `canceledAt: Date \| null`, `createdAt: Date`, `updatedAt: Date` |
| **Entity** | `Plan` | `UniqueEntityID` (UUIDv7) | Representação persistida de um item do catálogo (`plans.catalog.ts`).<br/>**Props:** `code: string`, `name: string`, `description: string`, `isDefaultFree: boolean`, `pricingModel: PricingModel`, `billingInterval: BillingInterval`, `prices: Record<SupportedCurrency, Money>`, `quotas: Record<QuotaKey, QuotaValue>`, `features: Record<FeatureKey, boolean>`, `isActive: boolean` |
| **Aggregate Root** | `Invoice` | `UniqueEntityID` (UUIDv7) | Registro financeiro de cobrança de um período da assinatura.<br/>**Props:** `organizationId: UniqueEntityID`, `subscriptionId: UniqueEntityID`, `provider: 'stripe' \| 'asaas'`, `externalInvoiceId: string`, `amount: Money`, `status: InvoiceStatus` (`'OPEN' \| 'PAID' \| 'FAILED' \| 'VOID'`), `hostedInvoiceUrl: string \| null`, `periodStart: Date`, `periodEnd: Date`, `paidAt: Date \| null`, `failedAt: Date \| null`, `failureReason: string \| null`, `createdAt: Date` |
| **Value Object** | `Money` | Valor (`{ amountCents: number, currency: SupportedCurrency }`) | Inteiro `>= 0` em centavos + moeda ISO 4217 (`BRL` \| `USD`). Métodos: `add(other)`, `subtract(other)`, `multiply(factor)`, `equals(other)`. Garante que moedas distintas nunca se misturam (`BILLING.CURRENCY_MISMATCH`). |
| **Domain Factory** | `SubscriptionDomainFactory` | — | `createInitialFreeSubscription({ organizationId, defaultFreePlan, now })`: instancia a assinatura `ACTIVE` no plano `isDefaultFree: true` sem provedor externo (`provider: null`, `quantity: 1`). |
| **Domain Service / Strategy** | `SubscriptionPricingStrategy` + `ProrationCalculatorDomainService` | — | Estratégia extensível de precificação por `pricingModel` (`FreePricingStrategy`, `FlatRatePricingStrategy`). O `ProrationCalculatorDomainService` calcula `{ unusedCredit: Money, newPlanRemainingCost: Money, netCharge: Money }` em trocas de plano `FLAT_RATE`. |

### 1.3. Máquina de Estados da Assinatura (`SubscriptionStatus`)

```mermaid
stateDiagram-v2
    [*] --> ACTIVE_FREE: tenancy.organization.created.v1 (Plano isDefaultFree)
    ACTIVE_FREE --> ACTIVE_PAID: Webhook Checkout Paid (Plano FLAT_RATE)
    ACTIVE_PAID --> ACTIVE_CANCEL_SCHEDULED: CancelSubscription (cancelAtPeriodEnd = true)
    ACTIVE_CANCEL_SCHEDULED --> ACTIVE_PAID: ReactivateSubscription (cancelAtPeriodEnd = false)
    ACTIVE_CANCEL_SCHEDULED --> ACTIVE_FREE: Webhook Period Ended (Reverte para Plano Free)
    ACTIVE_PAID --> PAST_DUE: Webhook Invoice Payment Failed
    PAST_DUE --> ACTIVE_PAID: Webhook Invoice Paid (Retentativa bem-sucedida)
    PAST_DUE --> ACTIVE_FREE: Webhook Subscription Ended (Expirou retentativas)
    ACTIVE_FREE --> CANCELED: tenancy.organization.deleted.v1
    ACTIVE_PAID --> CANCELED: tenancy.organization.deleted.v1
```

---

## 2. Invariantes e Catálogo Fechado de Erros

Toda violação retorna `Left<DomainError>` com `code` e `i18nKey` traduzidos em `src/shared/infra/i18n/locales/{en,pt-BR}/billing.json`.

| Invariante | Regra de Domínio / Aplicação | Código de Erro (`code`) | Chave i18n (`i18nKey`) | HTTP |
|---|---|---|---|---|
| **INV-01** | O catálogo deve conter exatamente 1 plano `isDefaultFree: true` (`pricingModel: 'FREE'`) e cada organização possui exatamente 1 `Subscription` | `BILLING.DEFAULT_FREE_PLAN_NOT_FOUND`<br/>`BILLING.SUBSCRIPTION_ALREADY_EXISTS` | `errors.billing.default_free_plan_not_found`<br/>`errors.billing.subscription_already_exists` | `500`<br/>`409 Conflict` |
| **INV-02** | `Money` nunca é negativo (`amountCents >= 0`) e nunca opera entre moedas distintas | `BILLING.INVALID_MONEY_AMOUNT`<br/>`BILLING.CURRENCY_MISMATCH` | `errors.billing.invalid_money_amount`<br/>`errors.billing.currency_mismatch` | `422`<br/>`422 Unprocessable Entity` |
| **INV-03** | Webhooks de pagamento têm assinatura criptográfica validada e cada `(provider, externalEventId)` é processado uma única vez | `BILLING.INVALID_WEBHOOK_SIGNATURE` | `errors.billing.invalid_webhook_signature` | `401 Unauthorized` |
| **INV-04** | Uso acima da quota numérica do plano ou acesso a *feature flag* desabilitada no plano é bloqueado | `BILLING.PLAN_QUOTA_EXCEEDED`<br/>`BILLING.FEATURE_NOT_AVAILABLE_IN_PLAN` | `errors.billing.plan_quota_exceeded`<br/>`errors.billing.feature_not_available_in_plan` | `403 Forbidden`<br/>`403 Forbidden` |
| **INV-05** | Não é permitido fazer downgrade para um plano cujo limite numérico (`max_members`) seja menor que o uso atual da organização | `BILLING.DOWNGRADE_EXCEEDS_TARGET_PLAN_QUOTA` | `errors.billing.downgrade_exceeds_target_plan_quota` | `422 Unprocessable Entity` |
| **INV-06** | Não é permitido iniciar checkout para o plano `Free` nem para o mesmo plano já ativo na assinatura | `BILLING.CANNOT_CHECKOUT_FREE_PLAN`<br/>`BILLING.ALREADY_ON_SELECTED_PLAN` | `errors.billing.cannot_checkout_free_plan`<br/>`errors.billing.already_on_selected_plan` | `400 Bad Request`<br/>`409 Conflict` |
| **INV-07** | Não é permitido cancelar o plano `Free`; e só é permitido reativar uma assinatura que esteja com `cancelAtPeriodEnd === true` | `BILLING.CANNOT_CANCEL_FREE_PLAN`<br/>`BILLING.SUBSCRIPTION_NOT_SCHEDULED_FOR_CANCELLATION` | `errors.billing.cannot_cancel_free_plan`<br/>`errors.billing.subscription_not_scheduled_for_cancellation` | `400 Bad Request`<br/>`400 Bad Request` |

Erros da integração de pagamento (`src/integrations/payment/contracts/payment.errors.ts`), que o use case repassa:

| Situação | Código de Erro (`code`) | Chave i18n (`i18nKey`) | HTTP |
|---|---|---|---|
| Assinatura do webhook inválida (INV-03) | `BILLING.INVALID_WEBHOOK_SIGNATURE` | `errors.billing.invalid_webhook_signature` | `401 Unauthorized` |
| O provedor não cobra nessa moeda | `BILLING.UNSUPPORTED_CURRENCY` | `errors.billing.unsupported_currency` | `422 Unprocessable Entity` |
| O provedor recusou a operação em definitivo | `BILLING.PAYMENT_REJECTED` | `errors.billing.payment_rejected` | `422 Unprocessable Entity` |
| O provedor não conhece a assinatura | `BILLING.EXTERNAL_SUBSCRIPTION_NOT_FOUND` | `errors.billing.external_subscription_not_found` | `404 Not Found` |
| Provedor sem credencial no env | `BILLING.PAYMENT_PROVIDER_NOT_CONFIGURED` | `errors.billing.payment_provider_not_configured` | `422 Unprocessable Entity` |

---

## 3. Commands, Queries, Subscribers e Projectors (`src/modules/billing/application/`)

### 3.1. Commands (Write — PostgreSQL + Outbox + Redis)

| Command | Input | Permissão / Regras | Integration Event (Outbox) |
|---|---|---|---|
| `CreateCheckoutSessionCommand` | `{ organizationId, planCode, currency, provider: 'stripe' \| 'asaas', successUrl, cancelUrl, ability }` | CASL `update Subscription`; INV-06; resolve provedor na `PaymentGatewayFactory`; cria sessão para o plano `FLAT_RATE` (`quantity: 1`) e retorna `{ checkoutUrl, sessionId }` | — |
| `ChangeSubscriptionPlanCommand` | `{ organizationId, targetPlanCode, ability }` | CASL `update Subscription`; INV-05 (valida se `currentMembers <= targetPlan.quotas.max_members`), INV-06; calcula pró-rata via `ProrationCalculatorDomainService`; atualiza plano no gateway externo e na `Subscription` local; invalida cache Redis `billing:entitlements:{orgId}` | `billing.subscription.updated.v1` |
| `CancelSubscriptionCommand` | `{ organizationId, ability }` | CASL `update Subscription`; INV-07; agenda cancelamento para o fim do ciclo no gateway externo; marca `cancelAtPeriodEnd = true`. No Asaas, quem encerra a assinatura em `currentPeriodEnd` é o job da T7.08 (ADR-0043) | `billing.subscription.updated.v1` |
| `ReactivateSubscriptionCommand` | `{ organizationId, ability }` | CASL `update Subscription`; INV-07; remove cancelamento agendado no gateway externo; marca `cancelAtPeriodEnd = false` | `billing.subscription.updated.v1` |
| `ProcessPaymentWebhookCommand` | `{ provider: 'stripe' \| 'asaas', rawBody: Buffer, signatureHeader: string }` | `@Public()`; INV-03 (valida assinatura + tabela `payment_webhook_events`); traduz payload via ACL:<br/>• `INVOICE_PAID`: grava `Invoice` (`PAID`), ativa/renova `Subscription`, invalida Redis. Se `periodStart` for anterior ao `currentPeriodStart` da `Subscription`, só grava a `Invoice`: não muda plano nem período (ADR-0043).<br/>• `INVOICE_PAYMENT_FAILED`: grava `Invoice` (`FAILED`), marca `Subscription` como `PAST_DUE`.<br/>• `SUBSCRIPTION_ENDED`: reverte `Subscription` para o plano `isDefaultFree: true`, invalida Redis. | • `billing.invoice.paid.v1` + `billing.subscription.updated.v1`<br/>• `billing.invoice.payment_failed.v1` + `billing.subscription.updated.v1`<br/>• `billing.subscription.updated.v1` |

### 3.2. Subscribers de Eventos Externos (`src/modules/billing/application/subscribers/` — [ADR-0038](../../decisions/0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md))

Sem classe base ([ADR-0039](../../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md)): o efeito no PostgreSQL e a conclusão da entrega saem no mesmo commit, então acontecem uma única vez. `Left` provoca nova tentativa; um caso esperado sem efeito devolve `right`.

| Subscriber | Evento consumido | Efeito no PostgreSQL (via `UnitOfWork`) | Efeito externo e repetição |
|---|---|---|---|
| `OnOrganizationCreatedSubscriber` | `tenancy.organization.created.v1` | Cria a `Subscription` inicial no plano `isDefaultFree: true` (`SubscriptionDomainFactory`) e emite `billing.subscription.updated.v1`. Se a organização já tem assinatura, devolve `right` sem efeito. | Nenhum: não chama o gateway de pagamento. |
| `OnOrganizationDeletedSubscriber` | `tenancy.organization.deleted.v1` | Marca a `Subscription` como `CANCELED`. Se já estiver `CANCELED`, devolve `right` sem efeito. | Se `externalSubscriptionId !== null`, chama `PaymentGateway.cancelSubscription({ immediately: true })` antes do commit. A chamada pode se repetir: a chave de idempotência é o próprio `externalSubscriptionId`, e a ACL trata "já cancelada" como sucesso. Apaga `billing:entitlements:{orgId}` no Redis (repetir é inofensivo). |

### 3.3. Queries (Read — MongoDB / PostgreSQL)

| Query | Fonte de Leitura | Permissão | Output |
|---|---|---|---|
| `ListAvailablePlansQuery` | Catálogo / PostgreSQL (`plans`) | `@Public()` | `Array<{ code, name, description, isDefaultFree, pricingModel, billingInterval, prices, quotas, features }>` |
| `GetBillingOverviewQuery` | MongoDB (`billing_overview_views`) | `PoliciesGuard` (`read Subscription` + filtro CASL Nível 2 para faturas caso o cargo tenha restrição ABAC `maxAmountCents` ou `allowedStatuses`) | `{ organizationId, organizationName, subscription: { planCode, planName, pricingModel, status, currentPeriodStart, currentPeriodEnd, cancelAtPeriodEnd }, quotas, features, usage: { currentMembers }, recentInvoices: Array<{ id, amountCents, currency, status, hostedInvoiceUrl, paidAt, createdAt }> }` |

### 3.4. Read Models / Projectors (`src/modules/billing/infra/persistence/mongodb/projectors/` — [ADR-0038](../../decisions/0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md))

| Projector | Base | Collection MongoDB | Chave do documento / `orderingKey` | Fonte do estado | Eventos consumidos | Comportamento |
|---|---|---|---|---|---|---|
| `BillingOverviewProjector` | `StateProjector` | `billing_overview_views` | `organizationId` (`[payload.organizationId]` nos eventos `tenancy.member.*` e `billing.*`) | Tabelas `subscriptions`, `plans` e `invoices`; `TenancyFacade.getOrganizationSummary` (nome) e `TenancyFacade.countActiveMembers` (uso) | • `tenancy.organization.created.v1`<br/>• `tenancy.organization.updated.v1`<br/>• `tenancy.organization.deleted.v1`<br/>• `tenancy.member.accepted.v1`<br/>• `tenancy.member.removed.v1`<br/>• `billing.subscription.updated.v1`<br/>• `billing.invoice.paid.v1`<br/>• `billing.invoice.payment_failed.v1` | Todo evento relê a visão inteira e substitui o documento.<br/>• `usage.currentMembers` é a contagem atual de membros, nunca um incremento.<br/>• `recentInvoices` são as 5 faturas mais recentes por `createdAt`.<br/>• Se a organização não existe mais, o estado é `null` e o documento é apagado.<br/>• Se a assinatura ainda não existe (o projector rodou antes do `OnOrganizationCreatedSubscriber`), o estado também é `null`; o documento nasce com o `billing.subscription.updated.v1` que o subscriber emite. |

---

## 4. Contratos Cross-Module (`src/shared/contracts/`)

### 4.1. Facade Exposta pelo `billing` (`BillingFacadeContract`)

```typescript
export interface CheckQuotaInput {
  organizationId: string
  featureKey: QuotaKey // ex.: 'max_members' | 'rate_limit_rpm'
  currentUsage: number
}

export interface CheckQuotaOutput {
  allowed: boolean
  limit: number | null // null quando 'unlimited'
  isUnlimited: boolean
  currentUsage: number
  planCode: string
  planName: string
}

export interface CheckFeatureFlagInput {
  organizationId: string
  featureKey: FeatureKey // ex.: 'custom_roles' | 'audit_logs' | 'custom_domain'
}

export interface CheckFeatureFlagOutput {
  allowed: boolean
  planCode: string
  planName: string
}

export interface AuditLogRetentionPolicyOutput {
  enabled: boolean
  retentionDays: number | 'unlimited'
}

export abstract class BillingFacadeContract {
  abstract checkFeatureQuota(input: CheckQuotaInput): Promise<CheckQuotaOutput>
  abstract hasFeatureFlag(input: CheckFeatureFlagInput): Promise<CheckFeatureFlagOutput>
  abstract getOrganizationRateLimitRpm(organizationId: string): Promise<number>
  abstract getOrganizationAuditLogPolicy(
    organizationId: string,
  ): Promise<AuditLogRetentionPolicyOutput>
}
```

### 4.2. Contrato do Gateway de Pagamento (`src/integrations/payment/`)

Definido no [ADR-0043](../../decisions/0043-contrato-do-payment-gateway.md). O trecho abaixo é igual ao código em `contracts/`.

```typescript
// contracts/payment.types.ts
export type PaymentProvider = "stripe" | "asaas";
export type PaymentCurrency = "BRL" | "USD";
export type PaymentBillingInterval = "MONTHLY" | "YEARLY";

// contracts/payment.gateway.ts
interface IdempotentInput {
  /** Created by the use case: the same one in every attempt of an operation. */
  readonly idempotencyKey: string;
}

export interface CreateCheckoutSessionInput extends IdempotentInput {
  /** Price of one unit in each `billingInterval`. */
  readonly amountCents: number;
  readonly billingInterval: PaymentBillingInterval;
  readonly cancelUrl: string;
  readonly currency: PaymentCurrency;
  /** Text the customer sees at the checkout. */
  readonly description: string;
  /** `null` for a provider without a price catalog. */
  readonly externalPriceId: string | null;
  readonly organizationId: string;
  readonly planCode: string;
  readonly quantity: number;
  readonly successUrl: string;
}

export interface CheckoutSession {
  readonly checkoutUrl: string;
  readonly sessionId: string;
}

export interface UpdateSubscriptionPlanInput extends IdempotentInput {
  readonly externalSubscriptionId: string;
  /** Price of one unit in each `newBillingInterval`. */
  readonly newAmountCents: number;
  readonly newBillingInterval: PaymentBillingInterval;
  /** `null` for a provider without a price catalog. */
  readonly newExternalPriceId: string | null;
  readonly newPlanCode: string;
  /** Not used by Stripe, which computes it, nor by Asaas, which has none. */
  readonly prorationAmountCents?: number;
  readonly quantity: number;
}

export interface CancelSubscriptionInput extends IdempotentInput {
  readonly externalSubscriptionId: string;
  /**
   * `false` keeps it active until the end of the paid period. Asaas only stops
   * the charges: the billing cancels it for real at that date (ADR-0043).
   */
  readonly immediately: boolean;
}

export interface ReactivateSubscriptionInput extends IdempotentInput {
  readonly externalSubscriptionId: string;
}

export interface VerifyWebhookInput {
  /** The body as received: parsing it first breaks the signature. */
  readonly rawBody: Buffer;
  /** Empty when the request came without the header. */
  readonly signatureHeader: string;
}

/**
 * Recurring payments of one provider (ADR-0043). Business failures are a
 * `Left`; a transient one is thrown and answers `503` (ADR-0035).
 */
export abstract class PaymentGateway {
  abstract readonly provider: PaymentProvider;

  /** The subscription only exists after the customer pays at `checkoutUrl`. */
  abstract createCheckoutSession(
    input: CreateCheckoutSessionInput,
    signal?: AbortSignal
  ): Promise<
    Either<UnsupportedCurrencyError | PaymentRejectedError, CheckoutSession>
  >;

  abstract updateSubscriptionPlan(
    input: UpdateSubscriptionPlanInput,
    signal?: AbortSignal
  ): Promise<
    Either<ExternalSubscriptionNotFoundError | PaymentRejectedError, void>
  >;

  /** Canceling a subscription that is already canceled is a success. */
  abstract cancelSubscription(
    input: CancelSubscriptionInput,
    signal?: AbortSignal
  ): Promise<
    Either<ExternalSubscriptionNotFoundError | PaymentRejectedError, void>
  >;

  /** Undoes a scheduled cancellation; one already canceled is rejected. */
  abstract reactivateSubscription(
    input: ReactivateSubscriptionInput,
    signal?: AbortSignal
  ): Promise<
    Either<ExternalSubscriptionNotFoundError | PaymentRejectedError, void>
  >;

  /** Local check, with no call to the provider. */
  abstract verifyAndParseWebhook(
    input: VerifyWebhookInput
  ): Promise<
    Either<InvalidWebhookSignatureError, NormalizedPaymentWebhookEvent>
  >;
}

// contracts/payment-webhook-event.ts
interface WebhookEventBase {
  /** Name the provider gives to the event, such as `invoice.paid`. */
  readonly eventType: string;
  /** With the provider, identifies the event: each one is processed once. */
  readonly externalEventId: string;
}

interface SubscriptionWebhookEvent extends WebhookEventBase {
  readonly externalCustomerId: string;
  readonly externalSubscriptionId: string;
  /** `null` when the provider did not return the one sent at the checkout. */
  readonly organizationId: string | null;
  /**
   * In an invoice event, the plan of that invoice, which may not be the current
   * one: an old invoice can be paid after a plan change (ADR-0043). `null` when
   * the provider did not return it.
   */
  readonly planCode: string | null;
}

interface InvoiceWebhookEvent extends SubscriptionWebhookEvent {
  readonly amountCents: number;
  readonly currency: PaymentCurrency;
  readonly externalInvoiceId: string;
  readonly hostedInvoiceUrl: string | null;
  readonly periodEnd: Date;
  readonly periodStart: Date;
}

export interface InvoicePaidWebhookEvent extends InvoiceWebhookEvent {
  readonly paidAt: Date;
  readonly type: "INVOICE_PAID";
}

export interface InvoicePaymentFailedWebhookEvent extends InvoiceWebhookEvent {
  readonly failedAt: Date;
  readonly failureReason: string | null;
  readonly type: "INVOICE_PAYMENT_FAILED";
}

export interface SubscriptionEndedWebhookEvent
  extends SubscriptionWebhookEvent {
  readonly endedAt: Date;
  readonly type: "SUBSCRIPTION_ENDED";
}

/** An event that does not matter to the billing; never an error. */
export interface IgnoredWebhookEvent extends WebhookEventBase {
  readonly type: "IGNORED";
}

/** Webhook of any provider in the language of the billing (ADR-0043). */
export type NormalizedPaymentWebhookEvent =
  | InvoicePaidWebhookEvent
  | InvoicePaymentFailedWebhookEvent
  | SubscriptionEndedWebhookEvent
  | IgnoredWebhookEvent;
```

O provedor vem da `PaymentGatewayFactory.resolve(provider)`, que devolve `Left(PaymentProviderNotConfiguredError)` quando falta alguma variável dele no env. Falha de configuração, como um plano sem preço no Stripe, lança `PaymentConfigurationError` e responde `500`. No Stripe, a troca de plano cobra a diferença na hora e não acontece se o pagamento falhar. Não há troca automática de provedor ([ADR-0005](../../decisions/0005-biblioteca-de-resiliencia.md)).

### 4.3. Facade Consumida pelo `billing` (`TenancyFacadeContract`)

O `BillingOverviewProjector` consome dois métodos, que precisam ler o PostgreSQL, nunca cache ou view, para o projector gravar o estado atual:
- `getOrganizationSummary(organizationId)`: nome da organização, ou `null` se ela foi excluída.
- `countActiveMembers(organizationId)`: número de `Membership`s ativos.

### 4.4. Integration Events Publicados pelo `billing`

| Evento | Quando é emitido | Payload (Resumo) | Consumidores |
|---|---|---|---|
| `billing.subscription.updated.v1` | `OnOrganizationCreatedSubscriber`, `ChangeSubscriptionPlanCommand`, `CancelSubscriptionCommand`, `ReactivateSubscriptionCommand`, `ProcessPaymentWebhookCommand` | `{ organizationId, subscriptionId, planCode, planName, pricingModel, status, cancelAtPeriodEnd, currentPeriodStart, currentPeriodEnd, quotas, features }` | `billing` (`BillingOverviewProjector`), `audit` |
| `billing.invoice.paid.v1` | `ProcessPaymentWebhookCommand` | `{ organizationId, subscriptionId, invoiceId, provider, amountCents, currency, hostedInvoiceUrl, periodStart, periodEnd, paidAt }` | `billing` (`BillingOverviewProjector`), `audit` |
| `billing.invoice.payment_failed.v1` | `ProcessPaymentWebhookCommand` | `{ organizationId, subscriptionId, invoiceId, provider, amountCents, currency, hostedInvoiceUrl, reason, failedAt }` | `notifications` (alerta por e-mail + in-app para os `Owners` da organização), `billing` (`BillingOverviewProjector`), `audit` |

---

## 5. Modelagem de Dados e Armazenamento

### 5.1. PostgreSQL — Prisma Schema (`plans`, `subscriptions`, `invoices`, `payment_webhook_events`)

```prisma
model Plan {
  id              String   @id @db.Uuid
  code            String   @unique @db.VarChar(50)
  name            String   @db.VarChar(100)
  description     String   @db.VarChar(255)
  isDefaultFree   Boolean  @default(false) @map("is_default_free")
  pricingModel    String   @map("pricing_model") @db.VarChar(30) // FREE | FLAT_RATE
  billingInterval String   @map("billing_interval") @db.VarChar(20) // MONTHLY | YEARLY
  prices          Json     @db.JsonB // { BRL: number, USD: number }
  quotas          Json     @db.JsonB // Record<QuotaKey, number | 'unlimited'>
  features        Json     @db.JsonB // Record<FeatureKey, boolean>
  isActive        Boolean  @default(true) @map("is_active")
  createdAt       DateTime @map("created_at") @db.Timestamptz(3)
  updatedAt       DateTime @map("updated_at") @db.Timestamptz(3)

  subscriptions Subscription[]

  @@map("plans")
}

model Subscription {
  id                     String    @id @db.Uuid
  organizationId         String    @unique @map("organization_id") @db.Uuid
  planId                 String    @map("plan_id") @db.Uuid
  planCode               String    @map("plan_code") @db.VarChar(50)
  pricingModel           String    @map("pricing_model") @db.VarChar(30)
  status                 String    @db.VarChar(30) // ACTIVE | PAST_DUE | CANCELED
  quantity               Int       @default(1)
  currency               String    @default("BRL") @db.VarChar(3)
  provider               String?   @db.VarChar(20) // stripe | asaas | null
  externalCustomerId     String?   @map("external_customer_id") @db.VarChar(120)
  externalSubscriptionId String?   @unique @map("external_subscription_id") @db.VarChar(120)
  currentPeriodStart     DateTime  @map("current_period_start") @db.Timestamptz(3)
  currentPeriodEnd       DateTime? @map("current_period_end") @db.Timestamptz(3)
  cancelAtPeriodEnd      Boolean   @default(false) @map("cancel_at_period_end")
  canceledAt             DateTime? @map("canceled_at") @db.Timestamptz(3)
  createdAt              DateTime  @map("created_at") @db.Timestamptz(3)
  updatedAt              DateTime  @map("updated_at") @db.Timestamptz(3)

  plan     Plan      @relation(fields: [planId], references: [id])
  invoices Invoice[]

  @@map("subscriptions")
}

model Invoice {
  id                String    @id @db.Uuid
  organizationId    String    @map("organization_id") @db.Uuid
  subscriptionId    String    @map("subscription_id") @db.Uuid
  provider          String    @db.VarChar(20)
  externalInvoiceId String    @map("external_invoice_id") @db.VarChar(120)
  amountCents       Int       @map("amount_cents")
  currency          String    @db.VarChar(3)
  status            String    @db.VarChar(20) // OPEN | PAID | FAILED | VOID
  hostedInvoiceUrl  String?   @map("hosted_invoice_url")
  periodStart       DateTime  @map("period_start") @db.Timestamptz(3)
  periodEnd         DateTime  @map("period_end") @db.Timestamptz(3)
  paidAt            DateTime? @map("paid_at") @db.Timestamptz(3)
  failedAt          DateTime? @map("failed_at") @db.Timestamptz(3)
  failureReason     String?   @map("failure_reason") @db.VarChar(255)
  createdAt         DateTime  @map("created_at") @db.Timestamptz(3)

  subscription Subscription @relation(fields: [subscriptionId], references: [id], onDelete: Cascade)

  @@unique([provider, externalInvoiceId], name: "uq_invoices_provider_external_id")
  @@index([organizationId, createdAt(sort: Desc)], name: "idx_invoices_org_created")
  @@map("invoices")
}

model PaymentWebhookEvent {
  id              String   @id @db.Uuid
  provider        String   @db.VarChar(20)
  externalEventId String   @map("external_event_id") @db.VarChar(120)
  eventType       String   @map("event_type") @db.VarChar(100)
  processedAt     DateTime @map("processed_at") @db.Timestamptz(3)

  @@unique([provider, externalEventId], name: "uq_payment_webhook_provider_event")
  @@map("payment_webhook_events")
}
```

> **Políticas PostgreSQL RLS (ver [ADR-0017](../../decisions/0017-isolamento-multi-tenant-rls.md)):** As tabelas `subscriptions` e `invoices` possuem `ENABLE ROW LEVEL SECURITY` e `FORCE ROW LEVEL SECURITY` baseadas em `organization_id`.

### 5.2. Chaves no Redis (`billing`)

| Chave Redis | Valor | TTL | Propósito |
|---|---|---|---|
| `billing:entitlements:{orgId}` | `{ planCode, planName, status, quotas, features }` | `15m` | Resposta em `< 1ms` para `BillingFacade.checkFeatureQuota`, `hasFeatureFlag` e `getOrganizationRateLimitRpm` |

---

## 6. Endpoints HTTP (`src/modules/billing/presentation/http/`)

| Método | Rota | Use Case (Command / Query) | Guard / Permissão CASL | HTTP Status Sucesso |
|---|---|---|---|---|
| `GET` | `/billing/plans` | `ListAvailablePlansQuery` | `@Public()` | `200 OK` |
| `GET` | `/organizations/:orgId/billing/overview` | `GetBillingOverviewQuery` | `PoliciesGuard` (`read Subscription`) | `200 OK` |
| `POST` | `/organizations/:orgId/billing/checkout` | `CreateCheckoutSessionCommand` | `PoliciesGuard` (`update Subscription`) | `201 Created` |
| `POST` | `/organizations/:orgId/billing/subscription/change-plan` | `ChangeSubscriptionPlanCommand` | `PoliciesGuard` (`update Subscription`) | `200 OK` |
| `POST` | `/organizations/:orgId/billing/subscription/cancel` | `CancelSubscriptionCommand` | `PoliciesGuard` (`update Subscription`) | `200 OK` |
| `POST` | `/organizations/:orgId/billing/subscription/reactivate` | `ReactivateSubscriptionCommand` | `PoliciesGuard` (`update Subscription`) | `200 OK` |
| `POST` | `/webhooks/payments/:provider` | `ProcessPaymentWebhookCommand` | `@Public()` (Validação de assinatura HMAC/Token) | `200 OK` |

---

## 7. Perguntas abertas

1. **`TenancyFacade` antes da F8.** O `BillingOverviewProjector` (T7.06) depende da `TenancyFacade`, implementada só na T8.08. **Recomendação:** criar o contrato na F7 e testar com um fake; a implementação real entra na T8.08. Decidir ao detalhar a T7.06.
2. **Cache do Redis apagado antes do commit.** O subscriber apaga `billing:entitlements:{orgId}` durante a transação. Uma leitura concorrente pode recriar a chave com o valor antigo, que dura até o TTL de 15 minutos. Decidir ao detalhar a T7.02 se isso é aceitável.
