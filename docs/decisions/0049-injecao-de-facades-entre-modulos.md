# ADR-0049: Tornar globais os módulos que exportam Facade para injetá-la entre contextos

- **Status:** Aceito
- **Data:** 2027-01-01
- **Aceito em:** 2027-01-02
- **Decisores:** José Victor
- **Tasks relacionadas:** T6.07b, T6.09, T7.07, T8.08
- **Complementa:** [ADR-0041](./0041-modulo-http-separado-do-modulo-do-contexto.md) (responde ao ponto "Em aberto")
- **Docs afetados:** [03-module-anatomy.md](../architecture/03-module-anatomy.md), [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) §5.5, `src/modules/AGENTS.md`

## Contexto

O [ADR-0041](./0041-modulo-http-separado-do-modulo-do-contexto.md) deixou em aberto como um módulo recebe a Facade de outro. O `no-cross-module` proíbe importar o módulo Nest do outro contexto, e as dependências são circulares: o `iam` usa a `TenancyFacade`, e o `tenancy` usa a `IamFacade`.

O primeiro caso chega na F6: `RequestAccountDeletionCommand` precisa de `TenancyFacade.getOrganizationsWhereUserIsSoleOwner` (INV-14), implementada só na T8.08.

## Opções consideradas

### Opção A — `@Global()` no `<ctx>.module.ts`
Quem consome injeta o contrato de `src/shared/contracts/facades/`, sem importar módulo nenhum.
- ✅ Uma linha por módulo; funciona na API e no worker; sem ciclo entre módulos Nest.
- ❌ Os use cases exportados também ficam globais no Nest. O `no-cross-module` continua impedindo outro módulo de importá-los.

### Opção B — `<ctx>-facade.module.ts` global, só com a Facade
- ✅ Só a Facade fica global.
- ❌ Um terceiro módulo Nest por contexto, para uma proteção que o `arch:check` já dá.

### Opção C — `register({ imports, facade })`, como no `AuthModule`
- ✅ Dependências explícitas no `AppModule`.
- ❌ Com dependências circulares, exige `forwardRef`, repetido na API e no worker.

## Decisão

**Opção A**, aceita por José Victor em 2027-01-02. Detalhes incluídos:

1. O contrato fica em `src/shared/contracts/facades/<ctx>.facade.ts` e nasce só com os métodos já consumidos.
2. A implementação da Facade não injeta Commands nem Facades de outros módulos, para não criar ciclo entre providers.
3. **Até a T8.08**, um módulo global provisório responde que não há organizações (`[]`). É verdade enquanto o `tenancy` não existe. A T8.08 o apaga, e um teste impede que os dois convivam.

## Consequências

- **Positivas:** nenhum módulo conhece o módulo Nest de outro; teste troca a Facade com um `override`.
- **Negativas / trade-offs aceitos:** a dependência entre contextos aparece no construtor, não nos `imports`. Se o provisório não for removido na F8, a INV-14 deixa de proteger.
- **Ações decorrentes:** implementar em T6.09 e T6.07b; remover o provisório na T8.08.

## Regras para a IA

1. Injete a Facade pelo contrato em `src/shared/contracts/facades/`; nunca importe o módulo de outro contexto nem use `forwardRef`.
2. Só o `<ctx>.module.ts` que exporta Facade leva `@Global()`; o `<ctx>-http.module.ts` nunca.
3. Implementação de Facade lê só os repositórios do próprio módulo.
