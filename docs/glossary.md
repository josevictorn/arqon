# Glossário (Linguagem Ubíqua)

Termos do domínio e da arquitetura. Use **exatamente** estes nomes no código (em inglês) e nos docs. Novo termo → adicione aqui no mesmo PR.

## Domínio de negócio

| Termo (código) | PT-BR | Definição | Módulo |
|---|---|---|---|
| `User` | Usuário | Pessoa com credenciais na plataforma; existe independentemente de organizações | iam |
| `Session` | Sessão | Login ativo de um usuário num dispositivo, com refresh token rotativo e flag `mfaVerified` | iam |
| `MFA` (`TOTP` / `Email OTP`) | Múltiplos Fatores | Segundo fator de autenticação via aplicativo autenticador (RFC 6238) ou código temporário por e-mail | iam |
| `Grace Period` (`PENDING_DELETION`) | Janela de Arrependimento | Período de 15 dias após o pedido de exclusão em que a conta fica desativada mas pode ser restaurada antes da anonimização definitiva | iam |
| `Organization` | Organização / Tenant | Unidade de isolamento de dados e cobrança; dona de membros, cargos e assinatura | tenancy |
| `Tenant` | Tenant | Sinônimo técnico de `Organization` no contexto de isolamento (`tenantId` = `organizationId`) | — |
| `Membership` | Vínculo / Membro | Relação `User` ↔ `Organization` com 1+ cargos | tenancy |
| `Role` | Cargo | Conjunto nomeado de `PermissionRule`s, definido por organização | tenancy |
| `Owner` (`isSystemOwner`) | Proprietário | Cargo de sistema imutável com `manage all`; toda organização tem ≥ 1 membro com ele | tenancy |
| `PermissionRule` | Regra de permissão | VO que compila ação + recurso + atributos amigáveis em regra CASL | tenancy |
| `Invite` | Convite | Convite pendente para um e-mail entrar numa organização com cargos pré-definidos | tenancy |
| `Slug` | Slug | Identificador único e legível da organização na URL | tenancy |
| `Plan` | Plano | Oferta comercial configurável em `plans.catalog.ts` (`FREE` ou `FLAT_RATE`) com preço, `quotas` numéricas e `features` booleanas | billing |
| `Subscription` | Assinatura | Vínculo `1:1` da organização a um plano ativo (nasce no plano `Free` local e evolui via checkout/webhooks) | billing |
| `Invoice` | Fatura | Cobrança financeira de um período de uma assinatura paga | billing |
| `Money` | Dinheiro | VO com valor em centavos (inteiro `>= 0`) + moeda ISO 4217 (`BRL` \| `USD`) | billing |
| `Quota` (`QuotaKey`) | Quota numérica | Limite quantitativo de uso definido pelo plano (`number \| 'unlimited'`, ex.: `max_members`, `rate_limit_rpm`) | billing |
| `Feature Flag` (`FeatureKey`) | Funcionalidade do plano | Capacidade booleana liberada pelo plano (`boolean`, ex.: `custom_roles`, `audit_logs`, `custom_domain`) | billing |
| `Proration` | Pró-rata | Ajuste de valor ao trocar de plano no meio do período | billing |
| `Notification` | Notificação | Mensagem in-app para um usuário | notifications |
| `NotificationPreference` | Preferência | Canais que o usuário aceita por tipo de notificação | notifications |
| `AuditLog` | Log de auditoria | Registro imutável de uma ação relevante (ator, ação, alvo, metadados) | audit |

## Arquitetura

| Termo | Definição |
|---|---|
| **Bounded Context / Módulo** | Fatia vertical em `src/modules/<ctx>` com domínio próprio |
| **Aggregate Root** | Entidade raiz que garante invariantes e emite domain events |
| **Value Object (VO)** | Objeto imutável definido por valor, que se valida na criação |
| **WatchedList** | Coleção que rastreia itens adicionados/removidos para persistência incremental |
| **Command** | Use case de escrita (Postgres + Outbox); retorna `Either` |
| **Query** | Use case de leitura (MongoDB/Redis); nunca instancia entidades |
| **Read Model / View** | Documento desnormalizado no MongoDB no formato pronto para a UI |
| **Projector** | Consumidor que atualiza Read Models a partir de Integration Events, idempotente por construção (`StateProjector`, `GroupStateProjector` ou `AppendProjector`) |
| **`StateProjector`** | Base de projector de view: relê o estado da chave no PostgreSQL e substitui (ou apaga) o documento |
| **`GroupStateProjector`** | Base de projector de view em que um evento afeta vários documentos: relê alguns ids ou o grupo inteiro, com a chave do grupo como `orderingKey` |
| **`AppendProjector`** | Base de projector de log: insere um documento por evento, com `_id = eventId` |
| **Subscriber** | Handler de evento que executa regra de negócio (não é projeção); sem classe base, com efeitos no Postgres só via `UnitOfWork` |
| **Domain Event** | Evento intra-módulo, em memória, dentro da transação |
| **Integration Event** | Evento versionado entre módulos, entregue pelo Outbox + Fila de entregas |
| **Outbox** | Tabela `outbox_events`, gravada na mesma transação da mudança; é o registro dos Integration Events |
| **Consumidor** | Projector ou subscriber registrado com `@IntegrationEventConsumer`; o nome `<ctx>.<nome-kebab>` é persistido, e renomear exige migration |
| **Entrega** (`EventDelivery`) | Par (evento, consumidor) a processar; é apagada quando conclui |
| **Fila de entregas** | Tabela `event_deliveries` no Postgres, processada pelo worker (ADR-0039) |
| **Fan-out** | Gravação de uma entrega por consumidor, na mesma transação do evento |
| ***Lease*** | Prazo em que uma entrega fica reservada a um worker; vencido o prazo, ela volta a ficar disponível |
| **Chave de ordenação** (`orderingKey`) | Valor que define a ordem das entregas de um consumidor; padrão `aggregateId`, e a chave do documento no `StateProjector` ou do grupo no `GroupStateProjector` |
| **Grupo de documentos** | Documentos de view que compartilham a mesma `orderingKey` (ex.: todos os membros de uma organização); cada documento pertence a um só grupo (ADR-0040) |
| **`FAILED`** | Status da entrega que esgotou as tentativas ou teve erro não retentável; não segura as próximas da mesma chave |
| **Redrive** | Devolver uma entrega `FAILED` para `PENDING` (`pnpm events:redrive`) |
| **Facade** | Contrato síncrono entre módulos em `shared/contracts/facades`; só retorna DTOs primitivos |
| **Gateway** | Porta (abstract class) para um serviço técnico ou externo |
| **ACL (Anti-Corruption Layer)** | Mapper que traduz o modelo de terceiros para o nosso contrato |
| **UnitOfWork (UoW)** | Abstração de transação atômica (entidades + outbox + domain events) |
| **Either** | `Left<Error>` / `Right<Value>`: erro como valor |

