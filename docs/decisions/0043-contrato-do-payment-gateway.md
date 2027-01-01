# ADR-0043: Ajustar o contrato do `PaymentGateway` para Stripe e Asaas

- **Status:** Aceito
- **Data:** 2026-12-30
- **Aceito em:** 2026-12-30
- **Atualizado:** 2027-01-01 — adendo com campos que faltavam no contrato. A decisão não mudou.
- **Decisores:** José Victor
- **Tasks relacionadas:** T5.04a, T5.04b, T5.05, T7.03, T7.04, T7.05
- **Docs afetados:** [billing/spec.md](../modules/billing/spec.md) §4.2, [05-integrations-resilience.md](../architecture/05-integrations-resilience.md)

## Contexto

O contrato da [spec do `billing`](../modules/billing/spec.md) §4.2 não pode ser implementado como está:

1. **Preço.** `createCheckoutSession` e `updateSubscriptionPlan` só recebem `externalPriceId`, um conceito do Stripe. No Asaas, o [checkout recorrente](https://docs.asaas.com/docs/checkout-com-assinatura-recorrente) recebe os dados da cobrança e o ciclo na própria chamada.
2. **Repetição.** O `@Resilient` repete chamadas que falharam por timeout. Sem chave de idempotência, um `POST` repetido pode criar um segundo recurso. O Stripe [aceita a chave](https://docs.stripe.com/api/idempotent_requests), mas o contrato não a transporta.
3. **Erros.** `verifyAndParseWebhook` devolve `Promise<NormalizedPaymentWebhookEvent>`, sem dizer como sai uma assinatura inválida. `DomainError` nunca é lançado ([ADR-0026](./0026-domain-error-nao-estende-error.md)).
4. **Evento normalizado.** `NormalizedPaymentWebhookEvent` não está definido em lugar nenhum, nem o que fazer com eventos que não interessam.

## Opções consideradas

### Opção A — Um contrato neutro, com valor, intervalo, chave de idempotência e `Either`
- ✅ O `billing` chama os dois provedores do mesmo jeito.
- ❌ Cada adapter ignora algum campo.

### Opção B — Manter o contrato e buscar o preço dentro do adapter do Asaas
- ✅ A spec não muda.
- ❌ O adapter precisaria ler o catálogo do `billing`: uma integração dependendo de um módulo.

### Opção C — Entregar só o Stripe na F5
- ✅ Menos trabalho agora.
- ❌ Contraria o PRD, que pede os dois, e deixa o contrato moldado ao Stripe.

## Decisão

**Opção A, aceita em 2026-12-30.** É a única que atende Stripe e Asaas sem a integração depender do catálogo do `billing`. Mudanças no contrato:

1. `createCheckoutSession` ganha `amountCents`, `billingInterval`, `description` e `idempotencyKey`; `externalPriceId` passa a `string | null`. `updateSubscriptionPlan` ganha `newAmountCents` e `idempotencyKey`, e `newExternalPriceId` passa a `string | null`.
2. Todo método devolve `Either`. Os erros do contrato são `InvalidWebhookSignatureError`, `UnsupportedCurrencyError`, `PaymentRejectedError` e `ExternalSubscriptionNotFoundError`. Falha transitória continua sendo exceção ([ADR-0035](./0035-integracao-externa-indisponivel-responde-503.md)).
3. `NormalizedPaymentWebhookEvent` é uma união por `type`: `INVOICE_PAID`, `INVOICE_PAYMENT_FAILED`, `SUBSCRIPTION_ENDED` e `IGNORED`. Todos trazem `externalEventId`. Os três primeiros trazem `externalSubscriptionId`, `externalCustomerId` e `organizationId` (`string | null`).
4. O adapter do Stripe usa o SDK oficial (`stripe`) com as tentativas automáticas desligadas (`maxNetworkRetries: 0`), porque o `@Resilient` já repete. O do Asaas usa `fetch`.
5. No Asaas, um checkout repetido após timeout é aceito: só uma URL chega ao usuário.

### Adendo (2027-01-01, T5.04a)

Campos que faltavam nos itens 1 e 3:

1. `updateSubscriptionPlan` ganha `newPlanCode` e `newBillingInterval`. Sem eles, os metadados da assinatura no provedor ficariam com o plano antigo, e o Asaas não receberia a troca de mensal para anual.
2. `cancelSubscription` e `reactivateSubscription` ganham `idempotencyKey`, como já pede a regra 2.
3. Todo evento traz `eventType`, o nome dado pelo provedor, inclusive `IGNORED`: a tabela `payment_webhook_events` exige a coluna.
4. `INVOICE_PAID`, `INVOICE_PAYMENT_FAILED` e `SUBSCRIPTION_ENDED` trazem `planCode` (`string | null`), para o `billing` saber qual plano ativar.
5. Os eventos de fatura trazem os dados que a `Invoice` do `billing` grava: `externalInvoiceId`, `amountCents`, `currency`, `hostedInvoiceUrl`, `periodStart`, `periodEnd` e `paidAt`, ou `failedAt` e `failureReason`. O fim de assinatura traz `endedAt`.

## Consequências

- **Positivas:** os dois provedores cabem no contrato; repetir uma chamada ao Stripe não duplica efeito.
- **Negativas / trade-offs aceitos:** checkouts órfãos possíveis no Asaas. O valor do plano existe no catálogo e no Stripe, e os dois precisam bater.
- **Ações decorrentes:** atualizar a spec do `billing` §4.2 na T5.04a.

## Regras para a IA

1. Todo método do `PaymentGateway` devolve `Either`; nunca lance erro de negócio do provedor.
2. Toda criação ou alteração leva `idempotencyKey`, gerada pelo use case e nunca pelo adapter.
3. As tentativas automáticas do SDK ficam desligadas: só o `@Resilient` repete.
4. Tipo de evento desconhecido vira `IGNORED`, nunca erro.
