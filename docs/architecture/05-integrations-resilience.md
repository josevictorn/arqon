> Extraído do blueprint original. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

# 6. Padrões de Integração Externa e Resiliência

Toda chamada para fora da aplicação (Gateways de Pagamento, ERPs, APIs governamentais, provedores de e-mail) passa por **3 camadas de proteção**:

## 6.1. Gateway Contract + Anti-Corruption Layer (ACL) + Provider Factory
1. **Gateway (`abstract class`)**: Contrato limpo que fala a linguagem do nosso domínio.
2. **ACL Mapper**: Classe estática que converte o JSON externo (ex: Stripe `Stripe.Invoice`) para o DTO do nosso contrato, protegendo o domínio contra mudanças na API de terceiros.
3. **Provider Factory**: Resolve de forma explícita qual provedor configurado/solicitado utilizar (ex: `stripe` ou `asaas`), **sem troca automática por Circuit Breaker** (ver [ADR-0005](../decisions/0005-biblioteca-de-resiliencia.md)).

## 6.2. Pipeline de Resiliência (`cockatiel` + decorator `@Resilient`)
Nenhuma chamada HTTP externa é feita "crua". Aplicamos políticas compostas via `@Resilient('<integration>')` na seguinte ordem:

```text
[Chamada do Gateway]
  └─> 1. Bulkhead (Limita concorrência máxima, ex: 20 reqs simultâneas)
       └─> 2. Circuit Breaker (Abre o circuito após 5 falhas consecutivas por 30s)
            └─> 3. Retry (3 tentativas com Exponential Backoff: 500ms, 1s, 2s + Full Jitter)
                 └─> 4. Timeout (Cancela tentativa individual se passar de 5000ms)
```

## 6.3. Rate Limiting Distribuído (Redis)
Implementado na T3.09 em `src/shared/infra/http/rate-limit/`: um guard global (`RateLimitGuard`) sobre o `@nestjs/throttler`, com os contadores no **Redis**, compartilhados por todas as réplicas.

| Limite | Quem conta | Valor | Onde vale |
|---|---|---|---|
| Global (`default`) | usuário autenticado; sem usuário, o IP | `RATE_LIMIT_DEFAULT_LIMIT` por `RATE_LIMIT_DEFAULT_TTL_MS` (padrão 100 / min) | toda rota, contador por rota |
| Da rota (`@RateLimit`) | `by: "ip"` (rotas públicas como `/auth/login`) ou `by: "user"` (cai para o IP sem usuário) | o do decorator, ex.: `@RateLimit({ limit: 5, ttl: "1m", by: "ip" })` | **substitui** o global naquela rota ou controller |
| Da organização (`organization`) | tenant ativo (`RequestContextPort.tenantId`, ADR-0016) | `OrganizationRateLimitPolicy.getRpm(orgId)` por minuto | toda requisição com tenant, **somado** aos de cima; um contador por organização para todas as rotas |

- **Plano da organização:** a porta `OrganizationRateLimitPolicy` (`src/shared/application/rate-limit/`) devolve hoje `RATE_LIMIT_ORG_DEFAULT_RPM` (padrão 600) para todas. A T7.07 liga a porta ao `BillingFacade.getOrganizationRateLimitRpm`, que lê o `rate_limit_rpm` do plano no cache `billing:entitlements:{orgId}` (ADR-0018; ex.: `free` = 60 req/min).
- **Algoritmo:** janela fixa num script Lua atômico (`INCR`, `PEXPIRE` só no primeiro hit, marcador de bloqueio). Uma ida ao Redis por limite e por requisição. Passou do limite = bloqueado por uma janela inteira (o `blockDuration` padrão do throttler). Chaves: `${REDIS_KEY_NAMESPACE}${APP_SLUG}:rate-limit:{<limite>:<sha256(rota:tipo:id)>}` (o IP nunca vai cru ao Redis) e `…:rate-limit:{organization:<orgId>}`, com `:block` para o bloqueio. A *hash tag* `{…}` mantém as duas no mesmo slot de um Redis Cluster.
- **Resposta:** o excesso responde `429` em Problem Details (`COMMON.TOO_MANY_REQUESTS`, `detail` traduzido com os segundos de espera), com `Retry-After`. As respostas limitadas levam `RateLimit-Limit`, `RateLimit-Remaining` e `RateLimit-Reset` (segundos), no formato do [draft-ietf-httpapi-ratelimit-headers-06](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-ratelimit-headers-06), do limite mais restritivo. Os quatro headers ficam expostos no CORS. A linha canônica do `429` sai como `warn`, com `rateLimitScope` (`ip`/`user`/`organization`) e `rateLimitThrottler`.
- **Fora do limite:** `/health/*` e `/metrics` (`@SkipRateLimit()`), e contextos que não são HTTP (consumers, jobs).
- **Ordem dos guards:** o guard lê usuário e tenant da `RequestContextPort`, então é o **último** guard global: `JwtAuthGuard` → `TenantContextGuard` → `RateLimitGuard` (T5.06).
- Contadores de regra de negócio, como falhas de login por `(ip, email)` ou tentativas por `mfaChallengeToken`, **não** são rate limit HTTP: ficam no `iam` (T6.03/T6.04).

