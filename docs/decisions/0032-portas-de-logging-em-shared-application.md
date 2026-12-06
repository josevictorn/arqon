# ADR-0032: Portas de logging (`LoggerPort` / `LogContextPort`) em `src/shared/application`, não em `src/shared/core`

- **Status:** Aceito (complementa o [ADR-0013](./0013-estrategia-de-logging-canonical-logs-e-custo.md))
- **Data:** 2026-11-28
- **Decisores:** José Victor
- **Tasks relacionadas:** T3.08a
- **Docs afetados:** [09-observability.md](../architecture/09-observability.md), `src/shared/infra/AGENTS.md`, [AGENTS.md](../../AGENTS.md)

## Contexto

O [ADR-0013](./0013-estrategia-de-logging-canonical-logs-e-custo.md) (§2) diz que os Use Cases usam `LoggerPort.debug()` "via contrato abstrato em `shared/core`". O `src/shared/core` é a base que **todo** `domain/` importa. A regra `domain-pure` do `arch:check` (ADR-0010) barra imports de `application/`, `infra/` e `presentation/` a partir do `domain/`, mas não de `src/shared/core/`.

Com as portas em `shared/core`, uma entidade ou VO poderia importar o `LoggerPort` sem que nada acusasse, contrariando a regra "`domain/`: zero Logger" do mesmo ADR-0013. As outras portas de plataforma consumidas por Use Cases (`RequestContextPort`, `CacheGateway`, `DistributedLockGateway`, `UnitOfWork`) já vivem em `src/shared/application/`.

## Opções consideradas

### Opção A — `src/shared/core/logging/` (texto original do ADR-0013)
- ✅ Segue o ADR-0013 à letra.
- ❌ O `domain/` pode importar o logger sem que o `arch:check` barre: a regra "zero Logger no domínio" depende só de revisão.
- ❌ Mistura um contrato de aplicação com os blocos de DDD do core (`Either`, `Entity`, `DomainError`...).

### Opção B — `src/shared/application/logging/`
- ✅ A regra `domain-pure` já barra `domain/ → src/shared/application/`, então "zero Logger no domínio" passa a ser verificado pelo `arch:check`, sem regra nova.
- ✅ Fica junto das outras portas de plataforma dos Use Cases.
- ❌ Contradiz um trecho do ADR-0013, que precisa deste complemento.

## Decisão

Adotar a **Opção B**: `LoggerPort` (só `debug(message, meta?)`) e `LogContextPort` (`set(attributes)`) são `abstract class` em `src/shared/application/logging/`. As implementações (`PinoLoggerAdapter`, `AlsLogContext`) ficam em `src/shared/infra/observability/logging/`. O resto do ADR-0013 continua valendo.

## Consequências

- **Positivas:** o `arch:check` passa a barrar logger no `domain/`; todas as portas de plataforma ficam num lugar só.
- **Negativas / trade-offs aceitos:** quem ler só o ADR-0013 encontra o caminho antigo; o índice de ADRs aponta para este complemento.
- **Ações decorrentes:** portas criadas em `src/shared/application/logging/` (T3.08a); `09-observability.md` e `src/shared/infra/AGENTS.md` atualizados.

## Regras para a IA

1. Importe `LoggerPort` e `LogContextPort` de `@/shared/application/logging/`. Nunca crie portas de logging em `src/shared/core`.
2. `domain/` nunca importa logger (garantido pela regra `domain-pure`).
3. `LoggerPort` só tem `debug`. Não adicione `info`/`warn`/`error`: esses níveis são das fronteiras (ADR-0013).
