# src/integrations — gateways externos (regras locais)

Todo I/O com terceiros (pagamento, e-mail, storage, JWT, APIs externas) mora aqui.

## Estrutura por integração
```text
<name>/
├── contracts/<name>.gateway.ts        # abstract class na linguagem do domínio (o que os módulos importam)
├── providers/<provider>/
│   ├── <provider>-<name>.adapter.ts   # implementa o Gateway; único lugar com o SDK/HTTP externo
│   └── <provider>-acl.mapper.ts       # classe estática: payload externo → DTO do contrato
├── factories/<name>-gateway.factory.ts
└── <name>-integration.module.ts
```

## Regras
- Tipos do SDK externo (`Stripe.Invoice`...) **não vazam** do `providers/`: o adapter devolve só DTOs do contrato, via ACL mapper.
- Factory **explícita e determinística** (config/parâmetro). **Sem fallback automático** de provedor quando o circuito abre: falha rápido (ADR-0005).
- Todo método do adapter que faz I/O usa `@Resilient("<dominio>.<provedor>")` (bulkhead → circuit breaker → retry → timeout via `cockatiel`, `src/shared/infra/resilience/`). Chamada "crua" é bug. Mesma chave e mesmos overrides em todos os métodos do provedor (dividem bulkhead e circuito). **Último** parâmetro `signal?: AbortSignal` (sem default em nenhum parâmetro), repassado ao `fetch`/SDK, ou o timeout não cancela de verdade. Exemplo em [05 §6.2](../../docs/architecture/05-integrations-resilience.md).
- Só `TransientIntegrationError` (`fromHttpStatus` 429/5xx, `timeout`, `network`) repete e abre o circuito; 4xx de negócio vira erro do contrato. Não capture `IntegrationUnavailableError`/`TransientIntegrationError`: o filtro responde `503` (ADR-0035). `new Adapter()` no unit roda o método cru; a política se testa pelo `ResilienceRegistry` (sem decorator: `registry.execute(integration, operation, (signal) => …)`).
- Erros do provedor viram erros tipados do contrato (com `code` + `i18nKey`), não exceções do SDK. Pagamento: todo método devolve `Either`; `idempotencyKey` vem do use case; retry do SDK desligado; evento de webhook desconhecido vira `IGNORED` (ADR-0043). O adapter entra na lista `PAYMENT_GATEWAYS` do `PaymentIntegrationModule` e precisa ser construído sem credencial (crie o cliente do SDK só no primeiro uso); quem decide se o provedor está configurado é a `PaymentGatewayFactory`, por `PAYMENT_PROVIDER_ENV`. Ele roda `test/contracts/payment-gateway.contract.ts` com respostas HTTP gravadas, sem rede. Falha de configuração lança `PaymentConfigurationError` (`500`). Stripe: só `payment/providers/stripe/` importa `stripe`; o SDK não aceita `AbortSignal`, então o cliente é criado por chamada com um `fetch` que leva o `signal`; atualizar o pacote muda a versão da API, que precisa mudar também no endpoint de webhook; dados de teste em `test/support/stripe-api.ts`. Asaas: sem idempotência, sem pró-rata e sem cancelamento agendado (adendo T5.05 do ADR-0043); toda alteração lê o estado antes, para poder repetir; `externalReference` só por `AsaasAclMapper`; o token do webhook e a chave nunca vão para log ou erro; dados de teste em `test/support/asaas-api.ts`, ainda não conferidos no sandbox.
- JWT: `jose` com `EdDSA`/Ed25519, `kid` no header e chaves de `JWT_*` do env, atrás de `TokenEncrypterGateway` (ADR-0015). `InvalidAccessTokenError` não tem `code`/`i18nKey`: o motivo é só para log, e o `401` público nasce no guard (T5.06a).
- Storage (ADR-0045): só `storage/providers/` importa `@aws-sdk/*`. Só `avatars/` é público; URL pré-assinada nunca é gravada. `4xx` vira `StorageRequestRejectedError`, sem `code`/`i18nKey` (falha de configuração, `500`). Credenciais só por env validado; nada de segredo em código ou teste. E-mail: só `mail/providers/` importa `nodemailer`; textos em `i18n/locales/`; endereço, assunto e argumentos nunca vão para log ou erro, então o erro do `nodemailer` nunca vira `cause` (ADR-0044). `5xx` = `Left(MailRejectedError)`; credencial recusada = `MailAuthenticationError` (configuração, `500`). Template novo = chave em `mail-template-catalog.ts` + função em `templates/` + registro em `mail-template.renderer.ts`; a função devolve só texto (`MailContent`) e o `mail-layout.ts` monta e escapa o HTML. Links só por `link()` (`APP_WEB_URL` + `web-link.ts`); datas só por `dateTime()`, em UTC.

## Testes
- Unit dos módulos usam Fake Gateways (`test/fakes/`), nunca o adapter real.
- ACL mapper é função pura: cubra com unit (`*.spec.ts`) a conversão de cada payload externo.

## Referência
[05-integrations-resilience.md](../../docs/architecture/05-integrations-resilience.md) · [ADR-0005](../../docs/decisions/0005-biblioteca-de-resiliencia.md) · [ADR-0035](../../docs/decisions/0035-integracao-externa-indisponivel-responde-503.md).
