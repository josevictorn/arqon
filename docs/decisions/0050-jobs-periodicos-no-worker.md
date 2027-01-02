# ADR-0050: Rodar jobs periódicos de módulo no worker com uma classe base própria

- **Status:** Aceito
- **Data:** 2027-01-01
- **Aceito em:** 2027-01-02
- **Decisores:** José Victor
- **Tasks relacionadas:** T6.07d, T7.08
- **Complementa:** [ADR-0041](./0041-modulo-http-separado-do-modulo-do-contexto.md)
- **Docs afetados:** [03-module-anatomy.md](../architecture/03-module-anatomy.md), `src/modules/AGENTS.md`, `src/shared/infra/AGENTS.md`

## Contexto

A anonimização de contas vencidas (T6.07d) e o encerramento de assinaturas no Asaas (T7.08) rodam periodicamente. As specs dizem só "Worker/Cron".

Existe um job hoje, o `OutboxCleanupJob`, com laço, parada graciosa e logs próprios, registrado no `WorkersModule`. Um job de módulo não cabe ali, porque `src/shared` não importa `src/modules`. Também não cabe no `<ctx>.module.ts`, que a API carrega: ele rodaria em toda réplica da API.

## Opções consideradas

### Opção A — Classe base `PeriodicJob` + `<ctx>-jobs.module.ts` carregado só com os workers
- ✅ Reaproveita o código já testado do `OutboxCleanupJob`; nenhuma dependência nova.
- ✅ Respeita `RUN_WORKERS_IN_API`.
- ❌ Só intervalo fixo, sem horário ("todo dia às 3h"). Um módulo Nest a mais nos contextos com jobs.

### Opção B — `@nestjs/schedule`
- ✅ Expressões cron e API conhecida.
- ❌ Dependência nova. Também dispara em toda réplica e não traz parada graciosa, então o resto do trabalho é igual.

### Opção C — Cron externo (Kubernetes) chamando um script
- ✅ Nenhum processo de longa duração.
- ❌ Cada projeto derivado precisa configurar a própria plataforma, e em desenvolvimento nada roda.

## Decisão

**Opção A**, aceita por José Victor em 2027-01-02. Detalhes incluídos:

1. `PeriodicJob` fica em `src/shared/infra/jobs/`: intervalo, execução no boot, contexto `SYSTEM`, log de conclusão e de falha, e parada no `onModuleDestroy`. O `OutboxCleanupJob` passa a usá-la.
2. O job fica em `src/modules/<ctx>/infra/jobs/` e só chama um Command.
3. O `WorkerAppModule` importa o `<ctx>-jobs.module.ts`. O `AppModule` também, mas só com `RUN_WORKERS_IN_API=true`.
4. Vários workers rodam o mesmo job ao mesmo tempo. O Command precisa aceitar isso sem duplicar efeitos, por *locking* otimista ou `SKIP LOCKED`. Não há eleição de líder.

## Consequências

- **Positivas:** um só padrão para todo job; falha em um ciclo não derruba o processo.
- **Negativas / trade-offs aceitos:** sem horário fixo; o intervalo recomeça a cada deploy.
- **Ações decorrentes:** implementar na T6.07d; usar na T7.08.

## Regras para a IA

1. Job periódico estende `PeriodicJob` e é declarado só no `<ctx>-jobs.module.ts`.
2. Job não tem regra de negócio: chama um Command.
3. Todo Command chamado por job tem um teste com duas execuções simultâneas.
