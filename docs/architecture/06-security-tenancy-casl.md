> Extraído do blueprint original. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

> **Papel do PostgreSQL ([ADR-0031](../decisions/0031-papel-de-runtime-postgres-sem-bypassrls.md)):** a aplicação conecta com um papel `NOSUPERUSER NOBYPASSRLS` (`DATABASE_URL`). Só as migrations usam o owner (`DATABASE_MIGRATION_URL`). Sem isso, o RLS do [ADR-0017](../decisions/0017-isolamento-multi-tenant-rls.md) seria ignorado.

> **Guards ([ADR-0042](../decisions/0042-guards-de-autenticacao-e-portas-de-autorizacao.md)):** toda rota exige login, exceto as marcadas com `@Public()`. A ordem é `JwtAuthGuard` → `TenantContextGuard` → `RateLimitGuard` (globais) → `PoliciesGuard` (rotas com `@CheckPolicies`). Sessão revogada e permissões chegam por portas em `src/shared/application/auth/`, e erro ao consultá-las nega o acesso.

# 7. Segurança, Multi-Tenancy, Autenticação e Autorização (CASL)

## 7.1. Autenticação e Criptografia
- **Hashing de Senha**: **Argon2id** (configurado com custo de memória e paralelismo adequados).
- **JWT** (ver [ADR-0015](../decisions/0015-jwt-assimetrico-eddsa-ed25519.md)):
  - `accessToken`: Curta duração (15 min), assinado com chave assimétrica **EdDSA (`Ed25519`)** via `jose` com `kid` no header, contendo `{ sub: userId, sid: sessionId, mfa: boolean }`.
  - `refreshToken`: Longa duração (7 dias), token opaco aleatório armazenado com hash SHA-256 vinculado à `Session`/dispositivo, utilizando **Refresh Token Rotation** (invalidar toda a família de tokens em caso de reuso suspeito).
  - **Rotação da chave do `accessToken`** (T5.01b), sem derrubar quem está logado. Cada passo é um deploy, concluído em todas as instâncias antes do seguinte:
    1. Gere um par e um `JWT_KEY_ID` novos com o comando do `.env.example`. Nunca reutilize um `kid`.
    2. **Anuncie a chave nova:** acrescente `<kid novo>:<chave pública nova>` a `JWT_PREVIOUS_PUBLIC_KEYS`. O par ativo não muda. Com uma só instância, este passo é dispensável.
    3. **Troque a chave ativa:** ponha o par novo em `JWT_KEY_ID`, `JWT_PRIVATE_KEY` e `JWT_PUBLIC_KEY`, e deixe em `JWT_PREVIOUS_PUBLIC_KEYS` só `<kid antigo>:<chave pública antiga>`. O boot falha se o `kid` ativo continuar na lista.
    4. **Aposente a antiga:** passado o `JWT_ACCESS_EXPIRES_IN` (15 min) depois do passo 3, esvazie `JWT_PREVIOUS_PUBLIC_KEYS`.
    - **Chave privada vazada:** vá direto ao passo 3 com `JWT_PREVIOUS_PUBLIC_KEYS` vazia. Todo `accessToken` emitido deixa de valer, e os clientes obtêm outro com o `refreshToken`.

## 7.2. Multi-Tenancy, Cargos Customizados pelo Usuário & ABAC Dinâmico (CASL)
Em vez de `roles` engessadas no código (`enum`), o boilerplate implementa um motor de **Cargos Dinâmicos + ABAC (Attribute-Based Access Control)** por Organização (estilo AWS IAM / GitHub Enterprise).

O usuário **nunca envia JSON ou operadores de banco crus** pela API. O fluxo seguro de ponta a ponta funciona em **5 etapas (`Zod Input → PermissionRule VO → JSONB → Redis Hydration → CASL Check em 2 Níveis`)**:

### 1. Cargo Padrão Imutável (`Owner` — `isSystemOwner: true`)
- Na criação de qualquer `Organization`, a `RoleDomainFactory` cria automaticamente o cargo de sistema **`Owner`** com permissão total (`{ action: 'manage', subject: 'all' }`) e a flag `isSystemOwner: true`, atribuindo-o ao criador.
- **Invariantes Inegociáveis no Domínio (`domain/`)**:
  - Um cargo marcado com `isSystemOwner: true` **jamais pode ser deletado ou ter suas permissões reduzidas**.
  - Uma organização **jamais pode ficar com zero membros** vinculados ao cargo `Owner`.

### 2. Entrada Tipada do Usuário (`Zod DTO`)
Na UI de criação de cargos (`POST /organizations/:orgId/roles`), o usuário seleciona recursos, ações e restrições de atributos a partir de um catálogo seguro validado com **Zod**:

```typescript
// src/modules/tenancy/presentation/http/dtos/create-custom-role.dto.ts
import { z } from 'zod'
import { createZodDto } from 'nestjs-zod'

const permissionInputSchema = z.object({
  subject: z.enum(['Organization', 'Member', 'Invite', 'Role', 'Subscription', 'Invoice', 'AuditLog']),
  actions: z.array(z.enum(['create', 'read', 'update', 'delete', 'manage'])).min(1),
  // Atributos ABAC seguros que o usuário pode configurar na UI:
  attributes: z
    .object({
      onlyOwnResource: z.boolean().optional(), // Ex: "Apenas criados por mim"
      maxAmountCents: z.number().int().positive().optional(), // Ex: "Faturas até R$ X"
      allowedStatuses: z.array(z.string()).optional(), // Ex: "Apenas status DRAFT"
    })
    .optional(),
})

export const createCustomRoleSchema = z.object({
  name: z.string().min(2).max(50),
  description: z.string().max(200).optional(),
  permissions: z.array(permissionInputSchema).min(1),
})

export class CreateCustomRoleDto extends createZodDto(createCustomRoleSchema) {}
```

### 3. Compilador de Regras no Domínio (`PermissionRule` Value Object)
O Value Object `PermissionRule` traduz os atributos amigáveis escolhidos pelo usuário para a estrutura de condições (`$lte`, `$in`, `{{userId}}`) suportada nativamente pelo **CASL**, persistindo na coluna `permissions` (`JSONB`) da tabela `roles` no PostgreSQL:

```typescript
// src/modules/tenancy/domain/value-objects/permission-rule.vo.ts
export class PermissionRule extends ValueObject<CaslRawRule> {
  static createFromUserInput(input: PermissionInput): PermissionRule {
    const conditions: Record<string, unknown> = {}

    if (input.attributes?.onlyOwnResource) {
      conditions.createdById = '{{userId}}' // Placeholder resolvido em tempo de execução
    }
    if (input.attributes?.maxAmountCents !== undefined) {
      conditions.amountCents = { $lte: input.attributes.maxAmountCents }
    }
    if (input.attributes?.allowedStatuses?.length) {
      conditions.status = { $in: input.attributes.allowedStatuses }
    }

    return new PermissionRule({
      action: input.actions,
      subject: input.subject,
      conditions: Object.keys(conditions).length > 0 ? conditions : undefined,
    })
  }
}
```

Exemplo do JSON compilado salvo no banco para um cargo customizado `"Financeiro Júnior"`:
```json
[
  {
    "action": ["create", "read"],
    "subject": "Invite"
  },
  {
    "action": ["delete"],
    "subject": "Invite",
    "conditions": { "createdById": "{{userId}}" }
  },
  {
    "action": ["update"],
    "subject": "Invoice",
    "conditions": { "amountCents": { "$lte": 500000 } }
  }
]
```

### 4. Hidratação em Runtime pelo `TenantAbilityFactory` (< 1ms via Redis)
- Como um membro pode possuir **1 ou múltiplos cargos**, o sistema faz a união (`flatMap`) das regras de todos os cargos daquele membro e armazena no **Redis** (`permissions:org:${orgId}:user:${userId}`).
- O [`TenantAbilityFactory`](../../src/shared/infra/auth/casl/tenant-ability.factory.ts) transforma essas regras na `ability` do CASL, sem nenhum `if/else` de cargo no código. O `TenantContextGuard` o chama a cada requisição com tenant, e o controller recebe o resultado em `@CurrentTenant()`. Para cada regra, ele:
  1. **Valida o formato:** só `action`, `subject` e `conditions`, com igualdade (texto, número ou booleano), `$in` e `$lte`. Qualquer outra coisa (placeholder desconhecido, outro operador, `inverted`, `fields`) descarta a regra **inteira**, que deixa de conceder acesso. Ignorar só a parte desconhecida ampliaria a permissão. A quantidade descartada vai à linha canônica (`droppedPermissionRules`).
  2. **Troca `{{userId}}`**, também dentro de `$in`.
  3. **Protege o `$lte`:** para o CASL, um atributo ausente, `null` ou que não é número satisfaz `$lte`. A factory acrescenta `$gte: -Infinity` e `$ne: null`, e esses casos são negados.
  4. **Força `organizationId` por último**, sobrescrevendo o que a regra trouxer: nem `manage all` alcança outra organização.

```typescript
rules.push({
  action: rule.action,
  conditions: { ...hydratedConditions, organizationId }, // por último: nenhuma regra o substitui
  subject: rule.subject,
})
```
- Sempre que um cargo é editado ou atribuído a um membro (`tenancy.role.updated.v1` / `tenancy.member.roles_updated.v1`), o cache de permissões no Redis é invalidado instantaneamente, trocando a versão da organização depois do commit ([ADR-0046](../decisions/0046-revogacao-sem-corrida-e-limite-de-consultas-de-vinculo.md)).

### 5. Verificação CASL em 2 Níveis (Guard de Rota vs. Atributo na Entidade Real)
1. **Nível 1 — Na Porta HTTP (`PoliciesGuard`)**:
   - Verifica em `~0.5ms` se o usuário possui ao menos permissão geral para tentar a ação (ex: `@CheckPolicies((ability) => ability.can('delete', 'Invite'))`). Se o cargo não puder deletar nenhum convite, já barra com `403 COMMON.NOT_ALLOWED` sem consultar o PostgreSQL.
   - Uma regra com condições responde "pode tentar": a decisão final é sempre do nível 2. As políticas do controller e do método precisam passar todas. Sem tenant na requisição, a rota responde `500` (erro de programação, ADR-0042).
2. **Nível 2 — Dentro do Command (`UseCase`) sobre os Atributos da Entidade**:
   - Após carregar a entidade do PostgreSQL, o Command monta um **objeto simples** com os atributos dela e o passa ao helper `subject()` do CASL, que avalia todas as condições ABAC (`createdById`, `amountCents <= 500000`, `organizationId`). Nunca passe a entidade: o CASL compara valores simples, então um `UniqueEntityID` nunca bate, e `subject()` marca o objeto que recebe. Checar só pelo nome (`ability.can('delete', 'Invite')`) ignora as condições.
   - **`Organization`:** ela só tem `id`, então monte o subject com `organizationId` igual ao `id`. Sem isso, nem o `Owner` passa.
   - Exemplo testado: [`test/support/policies-example/`](../../test/support/policies-example/cancel-invite.command.ts).

```typescript
// src/modules/tenancy/application/use-cases/commands/cancel-invite.command.ts
import { subject } from '@casl/ability'

export class CancelInviteCommand {
  async execute({ ability, inviteId, organizationId }: CancelInviteInput): Promise<Either<DomainError, void>> {
    const invite = await this.invitesRepository.findById({ inviteId, organizationId })
    if (invite === null) {
      return left(new ResourceNotFoundError('Invite', inviteId))
    }

    // Avalia RBAC + condições ABAC sobre os valores simples da entidade
    const target = subject('Invite', {
      createdById: invite.createdById.toString(),
      organizationId: invite.organizationId.toString(),
    })
    if (ability.cannot('delete', target)) {
      return left(new NotAllowedError())
    }

    invite.cancel()
    await this.invitesRepository.save(invite)
    return right(undefined)
  }
}
```

