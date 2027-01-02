# ADR-0042: Guards globais negam por padrão e leem sessão e permissões por portas

- **Status:** Aceito — complementado por [ADR-0046](./0046-revogacao-sem-corrida-e-limite-de-consultas-de-vinculo.md) (cache versionado e limite de consultas de vínculo) e [ADR-0048](./0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) (ordem da revogação)
- **Data:** 2026-12-30
- **Aceito em:** 2026-12-30
- **Decisores:** José Victor
- **Tasks relacionadas:** T5.06a, T5.06b, T5.06c, T6.03, T8.06, T8.08
- **Complementa:** [ADR-0016](./0016-resolucao-tenant-ativo-por-requisicao.md)
- **Docs afetados:** [06-security-tenancy-casl.md](../architecture/06-security-tenancy-casl.md), [iam/spec.md](../modules/iam/spec.md) §5.2, [tenancy/spec.md](../modules/tenancy/spec.md) §4.1 e §5.2, `src/shared/infra/AGENTS.md`

## Contexto

Os guards ficam em `src/shared/infra/auth/` e são construídos na F5, mas os dados que eles leem pertencem a módulos que ainda não existem:

1. **Sessão revogada:** a chave `iam:session:revoked:{sessionId}` é gravada pelo `iam` (T6.03).
2. **Permissões do membro:** a chave `permissions:org:{orgId}:user:{userId}` é do `tenancy`. Se ela não estiver no Redis, o ADR-0016 manda consultar a `TenancyFacade`, implementada só na T8.08.

Também falta definir se uma rota sem anotação é pública ou protegida. As specs marcam as públicas com `@Public()`, o que sugere proteção por padrão, mas nenhum ADR diz isso.

## Opções consideradas

### Opção A — Guards globais, portas em `shared/application/auth/` e implementação padrão que nega
- ✅ Rota sem anotação exige login: esquecer o decorator não expõe nada.
- ✅ A F5 termina e é testável sem `iam` nem `tenancy`. Mesmo padrão da `OrganizationRateLimitPolicy`.
- ❌ Duas portas a mais, e o `AppModule` precisa ligar a do `tenancy` na F8.

### Opção B — Guards dependem direto da `TenancyFacadeContract`
- ✅ Uma abstração a menos.
- ❌ Sem implementação até a F8, a API não sobe, ou sobe com um stub da Facade inteira.

### Opção C — `@UseGuards(JwtAuthGuard)` em cada controller
- ✅ A proteção fica visível na rota.
- ❌ Esquecer o decorator deixa a rota aberta em silêncio, e o `RateLimitGuard` global rodaria antes de saber quem é o usuário.

## Decisão

**Opção A, aceita em 2026-12-30.** Esquecer um decorator não expõe rota, e a F5 termina sem depender de `iam` nem `tenancy`. Pontos:

1. **Ordem:** `JwtAuthGuard` → `TenantContextGuard` → `RateLimitGuard` (globais) → `PoliciesGuard` (só nas rotas com `@CheckPolicies`).
2. **Rota pública** só com `@Public()`. Recebem o decorator `/health/*` e `/metrics`.
3. **`SessionRevocationPort`:** `isRevoked(sessionId)` e `revoke(sessionId)`. A implementação em Redis fica em `shared/infra/auth/` e é a única que conhece a chave. O `iam` chama `revoke`.
4. **`MemberAuthorizationPort`:** `getContext({ userId, organizationId })`, com o formato de `MemberAuthorizationContextDto`. A implementação padrão responde `isMember: false`. Na F8, o `AppModule` liga a do `tenancy`. O cache no Redis fica no guard, com TTL de 1 h.
5. **Falha do Redis nega o acesso:** o erro sobe (`500`), e o guard nunca segue como se a sessão fosse válida.
6. **`TenantContextGuard`** age quando há `:orgId`, `:organizationId` ou `X-Organization-Id` numa rota não pública. Sem nenhum deles, a requisição segue sem tenant, e `@CurrentTenant()` ou `@CheckPolicies` nessa rota é erro de programação.

## Consequências

- **Positivas:** acesso negado por padrão em rotas, sessões e permissões; `iam` e `tenancy` entram sem mudar os guards.
- **Negativas / trade-offs aceitos:** com o Redis fora, nenhuma rota autenticada responde. Requisições com token inválido param antes do `RateLimitGuard`, portanto não contam no limite.
- **Ações decorrentes:** implementar em T5.06a, T5.06b e T5.06c; ligar as portas em T6.03 e T8.06.

## Regras para a IA

1. Rota sem login só com `@Public()`; nunca remova um guard global para liberar uma rota.
2. Só `src/shared/infra/auth/` lê ou grava `iam:session:revoked:*`. O `iam` usa a `SessionRevocationPort`.
3. Guard nunca importa de `src/modules/`: dados de módulo chegam por porta em `src/shared/application/auth/`.
4. Erro ao consultar sessão ou permissão nunca vira acesso permitido.
