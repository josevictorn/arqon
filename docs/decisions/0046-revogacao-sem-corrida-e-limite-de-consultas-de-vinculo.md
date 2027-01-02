# ADR-0046: Versionar o cache de permissões e limitar as consultas de vínculo por usuário

- **Status:** Aceito
- **Data:** 2027-01-01
- **Aceito em:** 2027-01-01
- **Decisores:** José Victor
- **Tasks relacionadas:** T5.06b, T5.06d, T8.03, T8.06, T8.08
- **Complementa:** [ADR-0042](./0042-guards-de-autenticacao-e-portas-de-autorizacao.md) e [ADR-0016](./0016-resolucao-tenant-ativo-por-requisicao.md)
- **Docs afetados:** [06-security-tenancy-casl.md](../architecture/06-security-tenancy-casl.md), [tenancy/spec.md](../modules/tenancy/spec.md) §3 e §5.2, `src/shared/infra/AGENTS.md`

## Contexto

O review da T5.06b encontrou dois problemas no `TenantContextGuard`. Nenhum tem efeito hoje, porque a `MemberAuthorizationPort` padrão nega tudo. Os dois passam a valer quando a T8.06 ligar a porta do `tenancy`.

**1. Revogação perdida.** O ADR-0016 promete efeito imediato ao apagar a chave do Redis, mas a leitura e a gravação do cache não são atômicas:

1. a requisição A não acha a chave e lê `isMember: true` na porta;
2. `RemoveMemberCommand` faz commit e apaga a chave;
3. A grava `isMember: true` por 1 h, e o usuário removido mantém o acesso.

O mesmo vale para troca de cargo e para a ativação de `requireMfa`.

**2. Consultas sem limite.** O guard recusa antes do `RateLimitGuard`, e quem não é membro não vai para o cache. Um usuário logado que envia ids aleatórios em `X-Organization-Id` recebe só `403`, nunca `429`, e cada requisição vira uma consulta ao PostgreSQL. O ADR-0042 aceitou ficar fora do limite apenas para token inválido.

## Opções consideradas

### Problema 1 — Revogação perdida

#### Opção 1A — Versão por organização, gravada junto com o valor
O guard lê a entrada e a versão da organização; a entrada só vale se as duas versões forem iguais. Invalidar é gravar uma versão nova.
- ✅ A gravação atrasada leva a versão antiga e é ignorada. Dispensa Lua e mudanças no `CacheGateway`.
- ✅ Invalidar a organização inteira custa uma escrita, sem `deleteByPrefix`.
- ❌ Uma leitura a mais no Redis por requisição com tenant.
- ❌ Mudar um membro faz os demais da organização consultarem a porta mais uma vez.

#### Opção 1B — Gravação condicional com script Lua
- ✅ Uma única leitura quando a chave está no cache.
- ❌ Ainda precisa de uma versão ou marca de invalidação, mais uma operação nova no `CacheGateway` e no fake.

#### Opção 1C — Manter como está e reduzir o TTL para 60 s
- ✅ Mudança de uma linha.
- ❌ Só encurta a janela: a revogação deixa de ser imediata, e as consultas à porta aumentam.

### Problema 2 — Consultas sem limite

#### Opção 2A — Contar, por usuário, as consultas à porta
Antes de chamar a porta, o guard soma 1 a um contador do usuário; acima do limite, responde `429`.
- ✅ Protege o recurso caro. Quem já está no cache não é afetado, nem por abuso da própria conta em outras organizações.
- ✅ Não gasta a cota da organização, como a T5.06b exige.
- ❌ Recusas por falta de MFA com a entrada em cache continuam sem contar. Elas só custam leituras no Redis, como um token revogado.

#### Opção 2B — Separar o limite por usuário e rodá-lo antes do `TenantContextGuard`
- ✅ Conta toda requisição autenticada.
- ❌ Divide o `RateLimitGuard` em dois e muda a ordem dos guards do ADR-0042.

#### Opção 2C — Guardar também quem não é membro, com TTL curto
- ✅ Simples.
- ❌ Não resolve: cada id aleatório é uma chave nova. Também atrasa o efeito de um convite aceito.

## Decisão

**Opções 1A + 2A, aceitas em 2027-01-01.** Juntas, garantem que uma leitura antiga não sobreviva à invalidação e limitam o custo por usuário, sem mudar a ordem dos guards. Detalhes:

1. **Versão:** chave `permissions:org:{orgId}:version`, com um UUIDv7 novo a cada invalidação e TTL de 2 h. O TTL precisa ser maior que o da entrada (1 h) somado à duração de uma consulta. Versão ausente equivale a `null` e também é comparada.
2. **Leitura:** o guard lê a versão **antes** de chamar a porta e grava a entrada com essa versão.
3. **Invalidação:** uma porta em `shared/application/auth/`, implementada em `shared/infra/auth/`, é a única que grava a versão. O `tenancy` a chama **depois** do commit.
   - **Commands** a chamam logo depois do `uow.execute`.
   - **Subscribers** não a chamam: eles rodam na transação da entrega, antes do commit. O `OnUserAnonymizedSubscriber` emite `tenancy.member.removed.v1` por organização, e um segundo consumidor, `tenancy.permission-cache-subscriber`, chama a porta (definido na T5.06d). A entrega só existe depois do commit, e a fila repete se o Redis falhar. A alternativa, um `afterCommit` no `UnitOfWork`, mudaria o [ADR-0030](./0030-contrato-do-unit-of-work.md) e perderia a invalidação se o processo caísse logo após o commit.
4. **Limite:** 30 consultas por minuto por usuário, somando todas as rotas, no mesmo storage do `RateLimitGuard`. O excesso responde `429 COMMON.TOO_MANY_REQUESTS` com `Retry-After`.

O valor de 30 por minuto é uma estimativa inicial, sem medição.

## Consequências

- **Positivas:** a corrida deixa de estender um acesso revogado; testar ids em massa não sobrecarrega o PostgreSQL.
- **Negativas / trade-offs aceitos:** uma leitura a mais no Redis por requisição com tenant; mais consultas à porta logo após mudanças de membros; na anonimização, a revogação espera a fila, e vale o TTL da entrada se a entrega terminar em `FAILED`.
- **Fora desta decisão:** se o Redis falhar entre o commit e a invalidação, a entrada antiga vale até o TTL. A versão também depende de o Redis não descartar chaves por falta de memória.
- **Ações decorrentes:** implementar na [T5.06d](../roadmap/tasks/T5.06d-versioned-permission-cache.md), antes da T8.03, a primeira que invalida o cache; testar a corrida com uma porta que só responde depois da invalidação; testar o `429` com ids aleatórios.

## Regras para a IA

1. Nunca apague nem grave `permissions:org:*` fora de `src/shared/infra/auth/`: invalide pela porta, depois do commit. Dentro de um subscriber, emita o evento e invalide em outro consumidor.
2. Leia a versão antes de consultar a `MemberAuthorizationPort`, nunca depois.
3. Toda consulta à `MemberAuthorizationPort` feita pelo guard passa antes pelo contador do usuário.
