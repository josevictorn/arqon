# Spec Técnica — Módulo `notifications` (In-App Inbox, Transactional Emails & Preferences)

> Fonte da verdade de **engenharia e modelo de domínio** do módulo `notifications`. Derivada do [PRD aprovado (`./prd.md`)](./prd.md). Arquitetura técnica: [03-module-anatomy.md](../../architecture/03-module-anatomy.md), [04-cqrs-and-events.md](../../architecture/04-cqrs-and-events.md), [05-integrations-resilience.md](../../architecture/05-integrations-resilience.md).

- **Status:** ✅ Especificado
- **PRD:** [`./prd.md`](./prd.md)
- **Fase do roadmap:** F9
- **ADRs relevantes:** [0005](../../decisions/0005-biblioteca-de-resiliencia.md), [0009](../../decisions/0009-domain-events-e-unit-of-work.md), [0014](../../decisions/0014-identificadores-uuidv7.md), [0039](../../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md), [0040](../../decisions/0040-projector-com-varios-documentos-por-evento.md) (⏳ Proposto)

---

## 1. Modelo de Domínio (`src/modules/notifications/domain/`)

> Regra inegociável: `domain/` é TypeScript puro (zero imports de NestJS, Prisma, MongoDB, `nodemailer` ou Zod).

### 1.1. Aggregates, Entities e Value Objects

| Tipo | Nome | Identidade | Responsabilidade e Propriedades |
|---|---|---|---|
| **Aggregate Root** | `Notification` | `UniqueEntityID` (UUIDv7) | Mensagem na Inbox In-App de um usuário destinatário.<br/>**Props:** `recipientUserId: UniqueEntityID`, `organizationId: UniqueEntityID \| null`, `category: NotificationCategory`, `type: string` (ex.: `'billing.invoice_payment_failed'`), `titleI18nKey: string`, `bodyI18nKey: string`, `interpolationArgs: Record<string, string \| number>`, `actionUrl: string \| null`, `readAt: Date \| null`, `createdAt: Date` |
| **Aggregate Root** | `NotificationPreference` | `UniqueEntityID` (UUIDv7) | Preferências de entrega de um usuário para uma categoria configurável.<br/>**Props:** `userId: UniqueEntityID`, `category: NotificationCategory`, `inAppEnabled: boolean`, `emailEnabled: boolean`, `updatedAt: Date` |
| **Value Object / Enum** | `NotificationCategory` | Valor (`'SECURITY_ALERT' \| 'BILLING_ALERT' \| 'TEAM_ACTIVITY'`) | Categoria configurável de notificação. *(E-mails transacionais críticos de acesso à conta operam fora dessa preferência por serem obrigatórios).* |

---

## 2. Invariantes e Catálogo Fechado de Erros

Toda violação retorna `Left<DomainError>` com `code` e `i18nKey` traduzidos em `src/shared/infra/i18n/locales/{en,pt-BR}/notifications.json`.

| Invariante | Regra de Domínio / Aplicação | Código de Erro (`code`) | Chave i18n (`i18nKey`) | HTTP |
|---|---|---|---|---|
| **INV-01** | Um evento entregue mais de uma vez não duplica notificação, contador nem documento de view. O e-mail é a exceção: pode sair repetido (*at-least-once*, ver §3.2) | — | — | — |
| **INV-02** | Um usuário só pode ler ou marcar como lida uma notificação cujo `recipientUserId === currentUserId` | `COMMON.RESOURCE_NOT_FOUND` | `errors.common.resource_not_found` | `404 Not Found` |
| **INV-03** | Marcar como lida uma notificação já lida (`readAt !== null`) é *no-op* idempotente (não reemite evento nem altera `readAt`) | — | — | `204 No Content` |
| **INV-04** | Categorias de preferência aceitas em `UpdateNotificationPreferences` são estritamente `SECURITY_ALERT`, `BILLING_ALERT` e `TEAM_ACTIVITY` | `NOTIFICATIONS.INVALID_NOTIFICATION_CATEGORY` | `errors.notifications.invalid_notification_category` | `422 Unprocessable Entity` |

---

## 3. Commands, Queries, Subscribers e Projectors (`src/modules/notifications/application/`)

### 3.1. Commands (Write — PostgreSQL + Outbox + `MailGateway`)

| Command | Input | Regras e Efeitos | Integration Event (Outbox) |
|---|---|---|---|
| `SendNotificationCommand` | `{ recipientUserId, recipientEmail, recipientName, recipientLocale, organizationId?, category, type, titleI18nKey, bodyI18nKey, interpolationArgs, actionUrl?, emailTemplate? }` | Consulta `NotificationPreference` do `recipientUserId` para `category` (default se não existir: `{ inAppEnabled: true, emailEnabled: true }`):<br/>• Se `inAppEnabled`: persiste `Notification` no Postgres e adiciona evento no Outbox.<br/>• Se `emailEnabled` e `emailTemplate` fornecido: envia e-mail via `MailGateway`. | `notifications.notification.created.v1` *(se `inAppEnabled === true`)* |
| `MarkNotificationAsReadCommand` | `{ userId, notificationId }` | INV-02, INV-03; se `readAt === null`, define `notification.markAsRead(now)` | `notifications.notification.read.v1` *(apenas se transicionou de não lida para lida)* |
| `MarkAllNotificationsAsReadCommand` | `{ userId }` | Marca todas as notificações com `recipientUserId === userId && readAt === null` como `readAt = now()` | `notifications.notifications.all_read.v1` |
| `UpdateNotificationPreferencesCommand` | `{ userId, preferences: Array<{ category: NotificationCategory, inAppEnabled: boolean, emailEnabled: boolean }> }` | INV-04; faz upsert das preferências por `(userId, category)` no PostgreSQL | — |

### 3.2. Subscribers de Eventos Externos (`src/modules/notifications/application/subscribers/` — [ADR-0038](../../decisions/0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md))

Sem classe base ([ADR-0039](../../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md)): o efeito no PostgreSQL e a conclusão da entrega saem no mesmo commit, então acontecem uma única vez. `Left` provoca nova tentativa; um caso esperado sem efeito devolve `right`.

**E-mail é *at-least-once*.** O `MailGateway` (SMTP) não aceita chave de idempotência, então o `eventId` não evita o reenvio. Se a entrega falhar ou o processo cair depois do envio e antes do commit, o e-mail sai de novo. Para reduzir a chance, todo subscriber grava no PostgreSQL primeiro e envia o e-mail por último. No Pipeline 2, uma falha de envio também desfaz a notificação in-app, que volta na próxima tentativa.

| Subscriber | Eventos consumidos | Pipeline | Efeito no PostgreSQL (via `UnitOfWork`) | Efeito externo e repetição |
|---|---|---|---|---|
| `TransactionalAuthEmailsSubscriber` | • `iam.email_verification.requested.v1`<br/>• `iam.mfa.email_otp_requested.v1`<br/>• `iam.password.reset_requested.v1`<br/>• `iam.user.deletion_requested.v1`<br/>• `iam.user.deletion_canceled.v1` | **Pipeline 1 (Apenas E-mail Obrigatório)** | Nenhum. | Renderiza o template i18n no `locale` do evento e envia 1 e-mail via `MailGateway` (`@Resilient('mail')`); pode repetir. |
| `OrganizationInviteEmailSubscriber` | • `tenancy.member.invited.v1` | **Pipeline 1 (Apenas E-mail Obrigatório)** | Nenhum. | Renderiza `emails.tenancy.organization_invite` no `locale` do convite e envia 1 e-mail para `email`; pode repetir. |
| `SecurityAlertsNotificationSubscriber` | • `iam.password.changed.v1`<br/>• `iam.mfa.enabled.v1`<br/>• `iam.mfa.disabled.v1`<br/>• `iam.session.revoked.v1` *(quando `reason === 'TOKEN_REUSE_DETECTED'`; outros motivos devolvem `right` sem efeito)* | **Pipeline 2 (`SendNotificationCommand` — `SECURITY_ALERT`)** | Consulta `IamFacade.getUserSummaryById(userId)` e executa `SendNotificationCommand`, que cria a `Notification`. Usuário anonimizado: `right` sem efeito. | 1 e-mail, conforme a preferência; pode repetir. |
| `BillingAlertsNotificationSubscriber` | • `billing.invoice.payment_failed.v1` | **Pipeline 2 (`SendNotificationCommand` — `BILLING_ALERT`)** | Consulta `TenancyFacade.getOrganizationOwnerUserIds(organizationId)` + `IamFacade.getUsersSummaryByIds(ownerIds)` e executa `SendNotificationCommand` para cada `Owner`, tudo na mesma transação. | 1 e-mail por `Owner`; se um envio falhar, os anteriores se repetem na próxima tentativa (ver [Perguntas abertas](#7-perguntas-abertas), item 1). |
| `TeamActivityNotificationSubscriber` | • `tenancy.member.accepted.v1` | **Pipeline 2 (`SendNotificationCommand` — `TEAM_ACTIVITY`)** | Executa `SendNotificationCommand` para quem enviou o convite, avisando que o novo membro entrou (ver [Perguntas abertas](#7-perguntas-abertas), item 2). | 1 e-mail, conforme a preferência; pode repetir. |
| `OnUserAnonymizedNotificationsSubscriber` | • `iam.user.anonymized.v1` | **Limpeza LGPD/GDPR** | Apaga todas as linhas de `notifications` e `notification_preferences` do `userId`. | Nenhum. As views do MongoDB são limpas pelo `NotificationsInboxProjector`, que consome o mesmo evento. |

### 3.3. Queries (Read — MongoDB / PostgreSQL)

| Query | Fonte de Leitura | Input | Output |
|---|---|---|---|
| `FetchUserNotificationsQuery` | MongoDB (`user_notifications_views` + `user_notification_counters_views`) | `{ userId, locale, unreadOnly?: boolean, cursor?: string, limit?: number }` | `{ unreadCount: number, items: Array<{ id, organizationId, category, type, title, body, actionUrl, readAt, createdAt }>, nextCursor: string \| null }` *(traduz `titleI18nKey` e `bodyI18nKey` usando `I18nService` em tempo de leitura)* |
| `GetNotificationPreferencesQuery` | PostgreSQL (`notification_preferences`) | `{ userId }` | `Array<{ category: NotificationCategory, inAppEnabled: boolean, emailEnabled: boolean }>` *(mesclando com defaults `true` para categorias ainda não persistidas)* |

### 3.4. Read Models / Projectors (`src/modules/notifications/infra/persistence/mongodb/projectors/` — [ADR-0038](../../decisions/0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md))

> ⏳ **Depende do [ADR-0040](../../decisions/0040-projector-com-varios-documentos-por-evento.md) (Proposto).** O projector grava vários documentos por evento, usando o destinatário como grupo.

| Projector | Base | Collection MongoDB | Chave do documento / `orderingKey` | Fonte do estado | Eventos consumidos | Comportamento |
|---|---|---|---|---|---|---|
| `NotificationsInboxProjector` | `StateProjector` (grupo) | • `user_notifications_views` (`_id` = `notificationId`)<br/>• `user_notification_counters_views` (`_id` = `recipientUserId`) | Grupo `recipientUserId` (`[payload.recipientUserId]` nos eventos `notifications.*`; em `iam.user.anonymized.v1`, o `userId`) | Tabela `notifications`; `IamFacade.getUserSummaryById` só em `iam.user.anonymized.v1` | • `notifications.notification.created.v1`<br/>• `notifications.notification.read.v1`<br/>• `notifications.notifications.all_read.v1`<br/>• `iam.user.anonymized.v1` | • `created` / `read`: relê a notificação citada.<br/>• `all_read`: relê as notificações que ainda aparecem como não lidas na view do usuário.<br/>• Nos três casos, `ttlExpiresAt` = `readAt` + 90 dias (se lida) e `unreadCount` é recontado no PG (`readAt IS NULL`), nunca incrementado.<br/>• `iam.user.anonymized`: confirma `isAnonymized` e apaga todos os documentos do usuário, sem depender de o subscriber de limpeza já ter rodado. |

---

## 4. Contratos Cross-Module e Gateways

### 4.1. Facades Consumidas pelo `notifications`
- **`IamFacadeContract.getUserSummaryById(userId)` / `getUsersSummaryByIds(userIds)`:** obtém `name`, `email` e `locale` atualizados do(s) destinatário(s), e `isAnonymized` na limpeza da inbox.
- **`TenancyFacadeContract.getOrganizationOwnerUserIds(organizationId)` e `getOrganizationSummary(organizationId)`:** obtém os `Owners` e o nome da organização para alertas de cobrança e equipe.

### 4.2. Integration Events Publicados pelo `notifications`

| Evento | Quando é emitido | Payload (Resumo) | Consumidores |
|---|---|---|---|
| `notifications.notification.created.v1` | `SendNotificationCommand` | `{ notificationId, recipientUserId, organizationId, category, type, titleI18nKey, bodyI18nKey, interpolationArgs, actionUrl, createdAt }` | `notifications` (`NotificationsInboxProjector`) |
| `notifications.notification.read.v1` | `MarkNotificationAsReadCommand` | `{ notificationId, recipientUserId, readAt }` | `notifications` (`NotificationsInboxProjector`) |
| `notifications.notifications.all_read.v1` | `MarkAllNotificationsAsReadCommand` | `{ recipientUserId, readAt }` | `notifications` (`NotificationsInboxProjector`) |

---

## 5. Modelagem de Dados e Armazenamento

### 5.1. PostgreSQL — Prisma Schema (`notifications` e `notification_preferences`)

```prisma
model Notification {
  id                String    @id @db.Uuid
  recipientUserId   String    @map("recipient_user_id") @db.Uuid
  organizationId    String?   @map("organization_id") @db.Uuid
  category          String    @db.VarChar(40) // SECURITY_ALERT | BILLING_ALERT | TEAM_ACTIVITY
  type              String    @db.VarChar(80)
  titleI18nKey      String    @map("title_i18n_key") @db.VarChar(120)
  bodyI18nKey       String    @map("body_i18n_key") @db.VarChar(120)
  interpolationArgs Json      @default("{}") @map("interpolation_args") @db.JsonB
  actionUrl         String?   @map("action_url") @db.VarChar(255)
  readAt            DateTime? @map("read_at") @db.Timestamptz(3)
  createdAt         DateTime  @map("created_at") @db.Timestamptz(3)

  @@index([recipientUserId, readAt, createdAt(sort: Desc)], name: "idx_notifications_recipient_unread")
  @@map("notifications")
}

model NotificationPreference {
  id           String   @id @db.Uuid
  userId       String   @map("user_id") @db.Uuid
  category     String   @db.VarChar(40)
  inAppEnabled Boolean  @default(true) @map("in_app_enabled")
  emailEnabled Boolean  @default(true) @map("email_enabled")
  updatedAt    DateTime @map("updated_at") @db.Timestamptz(3)

  @@unique([userId, category], name: "uq_notification_prefs_user_category")
  @@map("notification_preferences")
}
```

### 5.2. MongoDB Read Models (`user_notifications_views` e `user_notification_counters_views`)

- **`user_notifications_views`:**
  - Índices: `{ recipientUserId: 1, _id: -1 }`, `{ recipientUserId: 1, readAt: 1, _id: -1 }` e índice TTL `{ ttlExpiresAt: 1 }` (`expireAfterSeconds: 0`, preenchido com `readAt + 90 dias` quando a notificação é lida).
- **`user_notification_counters_views`:**
  - `_id`: `recipientUserId`
  - `unreadCount`: `number` (inteiro `>= 0`).

---

## 6. Endpoints HTTP (`src/modules/notifications/presentation/http/`)

| Método | Rota | Use Case (Command / Query) | Auth Guard | HTTP Status Sucesso |
|---|---|---|---|---|
| `GET` | `/me/notifications` | `FetchUserNotificationsQuery` | `JwtAuthGuard` | `200 OK` |
| `PATCH` | `/me/notifications/:notificationId/read` | `MarkNotificationAsReadCommand` | `JwtAuthGuard` | `204 No Content` |
| `POST` | `/me/notifications/read-all` | `MarkAllNotificationsAsReadCommand` | `JwtAuthGuard` | `204 No Content` |
| `GET` | `/me/notification-preferences` | `GetNotificationPreferencesQuery` | `JwtAuthGuard` | `200 OK` |
| `PUT` | `/me/notification-preferences` | `UpdateNotificationPreferencesCommand` | `JwtAuthGuard` | `200 OK` |

---

## 7. Perguntas abertas

1. **E-mail repetido no alerta de cobrança.** Com vários `Owner`s, basta um envio falhar para os anteriores se repetirem, até `EVENT_DELIVERY_MAX_ATTEMPTS` vezes, sem queda do processo. Uma saída é ter uma entrega por destinatário (um evento de "e-mail solicitado" por `Owner`), o que muda o desenho do módulo e exige ADR. Decidir antes da T9.03.
2. **Quem enviou o convite.** `tenancy.member.accepted.v1` não traz `invitedByUserId`, e nenhuma Facade o expõe. **Recomendação:** incluir o campo no payload antes de o evento ser publicado pela primeira vez (T8.05). Bloqueia o `TeamActivityNotificationSubscriber` (T9.03).
3. **E-mail com código vencido.** Com o backoff da fila, um OTP (5 min) ou token de reset (30 min) pode ser enviado depois de expirar. **Recomendação:** se `expiresAt` já passou, devolver `right` sem enviar. Decidir ao detalhar a T9.03.
