# ADR-0048: Guardar os refresh tokens rotacionados em tabela própria e revogar sessões no banco antes da denylist

- **Status:** Aceito
- **Data:** 2027-01-01
- **Aceito em:** 2027-01-02
- **Decisores:** José Victor
- **Tasks relacionadas:** T6.03a, T6.03b, T6.03c, T6.03d, T6.04c, T6.05a, T6.05b, T6.07b, T6.07d
- **Complementa:** [ADR-0015](./0015-jwt-assimetrico-eddsa-ed25519.md), [ADR-0042](./0042-guards-de-autenticacao-e-portas-de-autorizacao.md), [ADR-0050](./0050-jobs-periodicos-no-worker.md)
- **Docs afetados:** [iam/spec.md](../modules/iam/spec.md) §1.1, §3.2, INV-06 e §5.1, `AGENTS.md`

## Contexto

Detalhar a T6.03 revelou cinco pontos sem definição:

1. **Histórico de tokens.** A spec guarda os hashes antigos em `sessions.previous_refresh_token_hashes`, um array sem índice. Com um refresh a cada 15 minutos, são 672 hashes por sessão em 7 dias (cerca de 43 KB), regravados a cada refresh. Localizar a sessão por um hash antigo leria a tabela inteira.
2. **Validade.** "TTL de 7 dias" não diz se conta do login ou do último uso.
3. **Ordem da revogação.** A sessão é revogada no PostgreSQL e na denylist do Redis, sem transação comum.
4. **Listagem de sessões.** A spec manda a `ListMyActiveSessionsQuery` ler o PostgreSQL, mas o `AGENTS.md` diz que queries leem só MongoDB e Redis.
5. **Limpeza.** Sessões revogadas (`revoked_at` preenchido) e vencidas (`expires_at <= now()`) só são removidas na anonimização da conta, e uma sessão em uso contínuo insere um hash novo a cada refresh (~96 por dia) sem limite.

## Opções consideradas

### 1. Histórico de tokens

#### Opção 1A — Tabela `session_refresh_tokens`, com o hash como chave primária
- ✅ Busca por chave primária, tanto do token atual quanto de um antigo; cada rotação insere uma linha pequena.
- ❌ Uma tabela a mais. A entidade `Session` deixa de carregar o histórico.

#### Opção 1B — Manter o array, com índice GIN
- ✅ Sem tabela nova.
- ❌ A linha cresce a cada refresh e é regravada inteira, junto com o índice.

#### Opção 1C — Pôr o id da sessão no token e guardar só o hash atual
- ✅ Nenhum histórico.
- ❌ Qualquer segredo errado parece reuso: quem souber o id de uma sessão (ele está no JWT) consegue derrubá-la.

### 2. Validade

#### Opção 2A — 7 dias desde o último refresh
- ✅ Quem usa o produto toda semana não precisa logar de novo.
- ❌ Uma sessão em uso nunca expira sozinha.

#### Opção 2B — 7 dias desde o login
- ✅ Limita o tempo de vida de qualquer sessão.
- ❌ Todo usuário loga de novo a cada semana.

### 3. Ordem da revogação

#### Opção 3A — Commit no PostgreSQL e depois a denylist
- ✅ A revogação nunca se perde: o refresh já falha depois do commit.
- ❌ Se o Redis falhar nesse intervalo, o access token já emitido vale até expirar (no máximo 15 min).

#### Opção 3B — Denylist antes do commit
- ✅ Sem essa janela.
- ❌ Se o commit falhar, a sessão para por 15 minutos e depois volta a funcionar: o usuário acha que saiu, mas não saiu.

### 4. Limpeza de sessões e tokens

#### Opção 4A — Podar os hashes antigos na rotação e apagar sessões mortas em job periódico
- ✅ A sessão ativa nunca passa da janela de 7 dias de hashes, usando o mesmo índice `(session_id, created_at)` da chave estrangeira.
- ✅ Manter a sessão revogada por 24 horas (> 15 min do JWT) preserva a repetição idempotente do logout para regravar a denylist; depois o `ON DELETE CASCADE` leva os hashes restantes.
- ❌ Mais um `PeriodicJob` ([ADR-0050](./0050-jobs-periodicos-no-worker.md)) no `iam`.

#### Opção 4B — Fazer toda a limpeza em job periódico
- ✅ Nenhum `DELETE` durante o refresh.
- ❌ Exige um índice global em `session_refresh_tokens(created_at)`, encarecendo todo `INSERT` de rotação, e acumula hashes se o worker atrasar.

#### Opção 4C — Podar só na rotação e na revogação, sem job
- ✅ Nenhuma peça no worker.
- ❌ Sessões abandonadas (vencidas sem logout) e as próprias linhas revogadas de `sessions` ficam na tabela para sempre.

## Decisão

**1A + 2A + 3A + 4A, e ler as sessões no PostgreSQL**, aceitas por José Victor em 2027-01-02. Detalhes incluídos:

1. **Reuso:** um hash que está na tabela, mas não é o atual da sessão, revoga a sessão (INV-06). Um hash desconhecido responde `IAM.SESSION_EXPIRED_OR_REVOKED`. Não há tolerância para reuso logo após a rotação, como o PRD define: o cliente precisa fazer um refresh por vez.
2. **Revogação por reuso:** o `work` devolve `Right` com o resultado, e o Command o converte em `Left` **depois** do commit. Devolver `Left` dentro do `uow.execute` desfaria a revogação (ADR-0030).
3. **Denylist:** chamada logo depois do `uow.execute`. Se falhar, a requisição responde `500`. Revogar uma sessão já revogada devolve sucesso e grava a denylist de novo, para a repetição funcionar.
4. **Listagem:** `ListMyActiveSessionsQuery` lê o PostgreSQL. O usuário precisa ver na hora o efeito de encerrar um dispositivo, e a consulta é indexada por usuário. É uma exceção nominal à regra das queries.
5. **Retenção e limpeza:** `session_refresh_tokens` guarda `created_at` e tem índice `(session_id, created_at)` (usado tanto na poda por sessão quanto no `ON DELETE CASCADE`). A cada rotação, o repositório apaga na mesma transação os hashes daquela sessão com `created_at < now() - 7 dias` (já estariam vencidos mesmo sem rotação). Um `PeriodicJob` no `IamJobsModule` apaga em lotes com `FOR UPDATE SKIP LOCKED` as sessões com `expires_at < now()` ou `revoked_at < now() - 24h`; a trilha histórica permanece nos eventos `iam.session.*` consumidos pelo `audit`.

## Consequências

- **Positivas:** refresh com custo constante e volume de `sessions` e `session_refresh_tokens` limitado; nenhuma revogação confirmada se perde.
- **Negativas / trade-offs aceitos:** sessão em uso contínuo não expira; duas abas que renovam com o mesmo token podem encerrar a sessão; janela de até 15 minutos se o Redis falhar logo após o commit; um token antigo reapresentado mais de 7 dias após sua emissão responde `SESSION_EXPIRED_OR_REVOKED` em vez de `REFRESH_TOKEN_REUSED` (já estaria vencido).
- **Ações decorrentes:** atualizar a spec do `iam`, o `AGENTS.md` e as tasks `T6.03a` e `T6.07d`; implementar em T6.03a a T6.03d e o job de limpeza na T6.07d.

## Regras para a IA

1. Nunca devolva `Left` de dentro do `uow.execute` quando a revogação precisa ser gravada.
2. Chame `SessionRevocationPort.revoke` depois do `uow.execute`, para cada sessão revogada.
3. Só a `ListMyActiveSessionsQuery` do `iam` lê o PostgreSQL por este ADR; outra exceção exige um ADR.
4. Ao persistir uma rotação de `Session`, apague na mesma transação os `session_refresh_tokens` daquela sessão com `created_at < now() - 7 dias`.
