# ADR-0041: Separar o módulo HTTP do módulo do contexto

- **Status:** Aceito — complementado por [ADR-0049](./0049-injecao-de-facades-entre-modulos.md) (responde ao ponto "Em aberto") e [ADR-0050](./0050-jobs-periodicos-no-worker.md) (módulo de jobs)
- **Data:** 2026-12-30
- **Aceito em:** 2026-12-30
- **Decisores:** José Victor
- **Tasks relacionadas:** T4.03a (ponto em aberto), T4.14, T6.08, T6.10
- **Complementa:** [ADR-0038](./0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md), item 4
- **Docs afetados:** [03-module-anatomy.md](../architecture/03-module-anatomy.md), [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) §5.7, [src/modules/AGENTS.md](../../src/modules/AGENTS.md)

## Contexto

Os consumidores de Integration Events são providers do `<ctx>.module.ts` (ADR-0038). Dois processos precisam deles: a API, que grava uma entrega por consumidor registrado, e o worker, que as executa (ADR-0039, item 3).

Com um só módulo por contexto, importar o `<ctx>.module.ts` no worker também monta os controllers. As rotas de negócio passariam a responder na `WORKER_PORT` sem as proteções da API: o `WorkerAppModule` não carrega `RateLimitModule` nem `ValidationModule`, e os guards globais da F5 podem existir só na API. Além disso, um controller com dependência que só a API tem impediria o worker de subir.

Os consumidores dos módulos reais também usam **Facades de outros módulos**. O `OrganizationAuditLogProjector`, por exemplo, consulta as de `tenancy`, `billing` e `iam`. Quem fornece cada Facade é o `<ctx>.module.ts` do dono dela, então o worker precisa carregar esse módulo.

## Opções consideradas

### Opção A — `<Ctx>ConsumersModule` só com os consumidores
- ✅ O `<ctx>.module.ts` continua sendo o único ponto de entrada da API.
- ❌ Não resolve o caso das Facades: elas ficam no `<ctx>.module.ts`, que traz os controllers. Mover as Facades leva junto os repositórios e use cases, até só sobrarem os controllers do outro lado.

### Opção B — `<ctx>.module.ts` sem HTTP + `<ctx>-http.module.ts` com os controllers
- ✅ O worker carrega o contexto inteiro, com a Facade, e nenhuma rota.
- ✅ Regra simples: controller no módulo HTTP, todo o resto no módulo do contexto. Cada consumidor é declarado uma vez.
- ❌ Um arquivo a mais por módulo com rotas; o `<ctx>.module.ts` precisa exportar os use cases para o módulo HTTP.

### Opção C — Um módulo só, com as rotas também no worker
- ✅ Nenhum arquivo a mais.
- ❌ A segurança depende de nunca expor a `WORKER_PORT` e de lembrar de repetir cada proteção da API no worker.

## Decisão

**Opção B, aceita em 2026-12-30.** É a única que atende os consumidores que usam Facades e mantém as rotas fora do worker por construção. A mudança é barata agora, porque `src/modules/` ainda está vazio.

1. `<ctx>.module.ts` declara use cases, repositórios, consumidores e Facade. Não declara nem importa controllers.
2. `<ctx>-http.module.ts` declara os controllers e o que só existe para eles, e importa o `<ctx>.module.ts`. Módulo sem rotas não tem esse arquivo.
3. O `AppModule` importa o `<ctx>-http.module.ts` (ou o `<ctx>.module.ts`, se não houver rotas). O `WorkerAppModule` importa o `<ctx>.module.ts`.
4. O `<ctx>.module.ts` exporta a Facade e os use cases que os controllers usam. Para outros módulos, só a Facade é pública: o `no-cross-module` continua barrando o import dos use cases.

## Consequências

- **Positivas:** nenhuma rota de negócio no worker; consumidores com Facades funcionam nos dois processos; o boot do worker não depende da camada HTTP.
- **Negativas / trade-offs aceitos:** um arquivo a mais por módulo; a lista `exports` deixa de mostrar só o contrato público; o worker instancia use cases que talvez não use.
- **Em aberto:** como um módulo recebe a Facade de outro sem importar o módulo Nest dele. Decidir antes da primeira Facade consumida por outro módulo.
- **Ações decorrentes:** ✅ anatomia, `04-cqrs-and-events.md` e `src/modules/AGENTS.md` atualizados na T4.14; exemplo em [test/support/example-module/](../../test/support/example-module/), com o worker sem rotas provado em `test/messaging-module.e2e-spec.ts`.

## Regras para a IA

1. Controller é declarado só no `<ctx>-http.module.ts`; o `<ctx>.module.ts` nunca o declara nem importa o módulo HTTP.
2. Consumidores, use cases, repositórios e Facade ficam no `<ctx>.module.ts`.
3. O `WorkerAppModule` nunca importa um `*-http.module.ts`.
