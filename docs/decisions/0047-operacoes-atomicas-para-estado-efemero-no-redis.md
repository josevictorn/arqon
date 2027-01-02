# ADR-0047: Acrescentar operações atômicas ao `CacheGateway` para tokens, contadores e cooldowns

- **Status:** Aceito
- **Data:** 2027-01-01
- **Aceito em:** 2027-01-02
- **Decisores:** José Victor
- **Tasks relacionadas:** T6.02b, T6.02c, T6.02d, T6.03b, T6.04b, T6.04c, T6.04d, T6.05a, T6.07a
- **Docs afetados:** [iam/spec.md](../modules/iam/spec.md) §5.2, `src/shared/infra/AGENTS.md`

## Contexto

O `iam` guarda no Redis estado que decide segurança: tokens de uso único, tentativas de MFA, cooldowns e códigos TOTP já usados ([iam/spec.md](../modules/iam/spec.md) §5.2). O `CacheGateway` só tem `get`, `set`, `delete` e `deleteByPrefix`. Com `get` seguido de `set`:

1. duas requisições simultâneas consomem o mesmo token;
2. tentativas paralelas de MFA leem o mesmo contador e passam do limite de 5;
3. o mesmo código TOTP é aceito duas vezes.

A spec também guarda o desafio de MFA num só JSON (`{ userId, attempts, otpHash?, otpCooldownUntil? }`), que só pode ser alterado com leitura seguida de escrita.

Falta ainda definir a ordem entre a escrita no Redis e o commit no PostgreSQL, que não compartilham transação.

## Opções consideradas

### Opção A — Três operações novas no `CacheGateway`
`setIfAbsent(key, value, { ttlSeconds })` devolve se gravou; `take(key)` lê e apaga; `increment(key, { ttlSeconds })` soma 1 e define o TTL só na criação.
- ✅ Contrato, fake, adapter e suíte de contrato já existem.
- ✅ Cada operação é um comando do Redis ou um script Lua curto.
- ❌ O nome "cache" passa a cobrir estado que não pode ser recalculado.

### Opção B — Porta nova (`EphemeralStateGateway`) com as mesmas operações
- ✅ Separa cache de estado de segurança.
- ❌ Mais uma porta, um fake e uma suíte sobre o mesmo Redis.

### Opção C — `DistributedLockGateway` em volta de `get` e `set`
- ✅ Nenhuma operação nova.
- ❌ Várias idas ao Redis por verificação. O lock expira sem renovação, então a exclusão não é garantida.

### Opção D — Guardar tokens e contadores no PostgreSQL
- ✅ Mesma transação do agregado.
- ❌ Tentativas falhas precisariam de commit próprio (um `Left` desfaz a transação, ADR-0030), além de tabela e limpeza novas.

## Decisão

**Opção A**, aceita por José Victor em 2027-01-02. Detalhes incluídos:

1. **Emitir um token:** a escrita no Redis é o último passo dentro do `uow.execute`. Se ela falhar, nada é gravado e nenhum e-mail sai. Se o commit falhar, sobra um token que ninguém recebeu e que expira.
2. **Um token válido por usuário:** a chave do usuário guarda o hash vigente, e o consumo exige que ele seja o hash apresentado. Emitir outro invalida o anterior, mesmo em paralelo.
3. **Consumir um token:** valide primeiro o que não depende dele (como a política da nova senha) e só então chame `take`, antes da transação. Se o commit falhar depois, o usuário pede outro token.
4. **Contar tentativas:** incremente antes de verificar o código. Assim, requisições paralelas não passam do limite.
5. **Desafio de MFA** dividido em chaves separadas: dados, tentativas, hash do OTP e cooldown.
6. **Redis fora:** o erro sobe (`500`). Nunca conta como "não usado" ou "sem tentativas".

## Consequências

- **Positivas:** uso único e limites valem sob concorrência; `tenancy` e `billing` ganham as mesmas operações.
- **Negativas / trade-offs aceitos:** um token pode ser gasto sem efeito se o commit falhar; se o Redis perder dados, os tokens pendentes deixam de valer.
- **Ações decorrentes:** implementar na T6.02b; atualizar a §5.2 da spec do `iam`.

## Regras para a IA

1. Token de uso único é consumido só com `take`; nunca com `get` seguido de `delete`.
2. Limite de tentativas usa `increment` antes da verificação; nunca um contador dentro de um JSON.
3. Cooldown e anti-replay usam `setIfAbsent`.
4. Chaves levam o SHA-256 do token, nunca o token.
