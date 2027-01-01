# ADR-0043: Ajustar o contrato do `PaymentGateway` para Stripe e Asaas

- **Status:** Aceito
- **Data:** 2026-12-30
- **Aceito em:** 2026-12-30
- **Atualizado:** 2027-01-01 — adendos com campos que faltavam no contrato (T5.04a) com o comportamento do Stripe (T5.04b) e com o do Asaas (T5.05). A decisão não mudou.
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

### Adendo (2027-01-01, T5.04b)

Comportamento do adapter do Stripe:

1. **Troca de plano cobra na hora.** A diferença é faturada e cobrada no momento da troca (`proration_behavior: always_invoice`). Se o pagamento falhar, o plano não muda e o resultado é `PaymentRejectedError` (`payment_behavior: error_if_incomplete`). No padrão do Stripe, a troca valeria mesmo com a cobrança recusada.
2. **O Stripe calcula a pró-rata.** O adapter ignora `prorationAmountCents`, então o valor calculado pelo `billing` é só uma estimativa.
3. **Plano sem preço no Stripe é erro de configuração.** `externalPriceId: null`, preço que não existe na conta, credencial recusada e `idempotencyKey` reutilizada com outros dados lançam `PaymentConfigurationError`, que não é `DomainError` e responde `500`.
4. **Cancelamento imediato sem chave.** O Stripe não aplica idempotência a `DELETE`. O adapter lê a assinatura antes, e uma já encerrada conta como sucesso.
5. **Versão da API dos webhooks.** O endpoint no Stripe precisa usar a mesma versão do adapter (`2026-12-16.endive`). Uma fatura em formato antigo lança `PaymentConfigurationError`, para não perder um pagamento em silêncio.
6. **Limites dos eventos.** `failureReason` é sempre `null`, porque o evento não traz o motivo. Fatura sem assinatura ou em moeda fora de `BRL`/`USD` vira `IGNORED`.
7. **`planCode` é o plano da fatura.** O Stripe copia os metadados da assinatura quando finaliza a fatura, e a cópia não muda mais. Uma fatura antiga paga depois de uma troca traz o plano antigo. Por isso, o `billing` não troca plano nem período por uma fatura com `periodStart` anterior ao `currentPeriodStart` da assinatura (T7.05).
8. **Fim das retentativas.** A conta do Stripe precisa estar configurada para **cancelar** a assinatura quando as tentativas de cobrança acabam. Com a opção `unpaid`, o Stripe não envia `customer.subscription.deleted`, e a organização ficaria em `PAST_DUE` com as quotas pagas. O adapter não converte `unpaid` em `SUBSCRIPTION_ENDED`, porque a assinatura continuaria viva no Stripe.
9. **Motivo da recusa.** `PaymentRejectedError` não leva o motivo ao cliente. O código, o parâmetro e o id da requisição do Stripe vão para a linha canônica de log, em `paymentRejection`.

### Adendo (2027-01-01, T5.05)

Comportamento do adapter do Asaas. Foi escrito pela documentação; a conferência no sandbox está pendente (roteiro na [T5.05](../roadmap/tasks/T5.05-asaas-adapter.md)).

1. **Cancelamento no fim do ciclo.** O Asaas não oferece isso. Com `immediately: false`, o adapter deixa a assinatura `INACTIVE` e remove as cobranças pendentes, que o Asaas cria até 40 dias antes. `SUBSCRIPTION_ENDED` **não chega sozinho**: o `billing` chama `cancelSubscription({ immediately: true })` em `currentPeriodEnd` (T7.08). Um atraso não gera cobrança.
2. **Reativação.** A assinatura volta a `ACTIVE`, com a próxima cobrança no fim do último período cobrado.
3. **Troca de plano sem pró-rata.** O novo valor vale a partir da próxima cobrança, e `prorationAmountCents` é ignorado. Até lá, um upgrade não é cobrado. As cobranças pendentes, com o valor antigo, são removidas depois que o Asaas aceita a troca.
4. **Ligação com a organização.** O `externalReference` leva `<organizationId>:<intervalo>:<planCode>`. O intervalo está ali porque o webhook não traz o período pago: `periodStart` é o vencimento, e `periodEnd` é o vencimento mais um intervalo. Cobrança de assinatura sem `externalReference` lança `PaymentConfigurationError`, para não perder um pagamento em silêncio; com o de outro sistema, vira `IGNORED`.
5. **Eventos.** `PAYMENT_CONFIRMED` é `INVOICE_PAID`, `PAYMENT_OVERDUE` é `INVOICE_PAYMENT_FAILED` e `SUBSCRIPTION_DELETED` é `SUBSCRIPTION_ENDED`. `PAYMENT_RECEIVED` é ignorado: chega para a mesma cobrança de cartão cerca de 32 dias depois. O checkout só aceita cartão.
6. **Sem chave de idempotência.** O Asaas não documenta uma, então o adapter não envia `idempotencyKey`. Cada alteração lê o estado atual e pode ser repetida.
7. **Fim das retentativas.** Não há evento documentado para isso. O `billing` precisa de um prazo para encerrar uma assinatura `PAST_DUE` no Asaas (T7.08).
8. **Horários.** O Asaas envia datas sem fuso. O adapter assume o horário de Brasília.

## Consequências

- **Positivas:** os dois provedores cabem no contrato; repetir uma chamada ao Stripe não duplica efeito.
- **Negativas / trade-offs aceitos:** checkouts órfãos possíveis no Asaas. O valor do plano existe no catálogo e no Stripe, e os dois precisam bater.
- **Ações decorrentes:** atualizar a spec do `billing` §4.2 na T5.04a.

## Regras para a IA

1. Todo método do `PaymentGateway` devolve `Either`; nunca lance erro de negócio do provedor.
2. Toda criação ou alteração leva `idempotencyKey`, gerada pelo use case e nunca pelo adapter.
3. As tentativas automáticas do SDK ficam desligadas: só o `@Resilient` repete.
4. Tipo de evento desconhecido vira `IGNORED`, nunca erro.
