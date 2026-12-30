# Catálogo de Integration Events

Fonte única de **quais eventos existem, quem produz e quem consome**. Toda task que cria, altera ou consome um evento atualiza este arquivo no mesmo PR.

- **Nome do evento:** `<bounded-context>.<aggregate>.<action>.v<version>` (ex.: `billing.invoice.paid.v1`)
- **Entrega:** uma por consumidor, pela fila `event_deliveries` no PostgreSQL. Falha final = entrega `FAILED`. Ver [ADR-0039](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md) e [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md).
- **Contrato (schema Zod):** `src/shared/contracts/events/<ctx>/<aggregate>-<action>.v<N>.event.ts`.
- **Envelope:** `IntegrationEventEnvelope<TPayload>` (`eventId` UUIDv7, `eventName`, `schemaVersion`, `aggregateId`, `aggregateVersion`, `occurredAt`, `tenantId`, `correlationId`, `traceparent`, `actor`, `payload`). Ver [ADR-0019](../decisions/0019-envelope-integration-event.md).
- **Breaking change** → nova versão (`v2`), emitindo `v1` e `v2` em paralelo durante a transição.
- **`schemaVersion`** → revisão compatível dentro do mesmo `.vN`: começa em `1`, sobe `+1` a cada mudança compatível (ex.: campo opcional novo) e recomeça em `1` em cada novo `.vN`. Ver [ADR-0023](../decisions/0023-semantica-de-schema-version.md).

## Como declarar um contrato

Cada evento é declarado **uma vez**, em Zod, com `defineIntegrationEventContract` ([`define-integration-event-contract.ts`](../../src/shared/contracts/events/define-integration-event-contract.ts)). O helper deriva o schema do envelope completo (base do snapshot de JSON Schema da T4.10a), o `parse` que devolve `Either` e os tipos estáticos:

```ts
// src/shared/contracts/events/billing/invoice-paid.v1.event.ts
import { z } from "zod";
import {
  defineIntegrationEventContract,
  type IntegrationEventOf,
} from "../define-integration-event-contract";

export const invoicePaidV1 = defineIntegrationEventContract({
  eventName: "billing.invoice.paid.v1",
  schemaVersion: 1, // +1 a cada mudança compatível (ADR-0023)
  payloadSchema: z.object({
    invoiceId: z.uuid({ version: "v7" }),
    amountCents: z.number().int().min(0),
    paidAt: z.iso.datetime(), // datas sempre como string ISO 8601
  }),
});

export type InvoicePaidV1 = IntegrationEventOf<typeof invoicePaidV1>;

// Worker de entregas: invoicePaidV1.parse(envelope) -> Either<ZodError, InvoicePaidV1>
```

A definição **lança no carregamento do módulo** se o `eventName` fugir da convenção, se o `schemaVersion` não for inteiro `>= 1` ou se o payload não for conversível para JSON Schema (`z.date()`, `z.bigint()`, `z.map()`, `.transform()`).

> Até a T4.09, o objeto devolvido ainda tem os campos `topic` e `dlqTopic`, herdados do desenho anterior. Não os use.

## Nome do consumidor

Todo projector e subscriber tem um **nome persistido**, `<ctx>.<nome-kebab>`, declarado em `@IntegrationEventConsumer({ name })`:

- `<ctx>` é o módulo **do consumidor**, não o do evento.
- `<nome-kebab>` é o nome da classe em kebab-case. Se a classe começa com o nome do contexto, o prefixo sai: `BillingOverviewProjector` → `billing.overview-projector`; `OnOrganizationCreatedSubscriber` → `billing.on-organization-created-subscriber`.

O nome é gravado em cada linha de `event_deliveries`. **Renomear um consumidor exige uma migration** que atualize as entregas existentes; sem ela, nenhum worker reconhece as entregas antigas e elas ficam paradas.

## Eventos

Na coluna de consumidores, `[campo]` é a `orderingKey` quando ela não é o `aggregateId`. O sinal † marca consumidores que gravam ou alteram vários documentos por evento e dependem do [ADR-0040](../decisions/0040-projector-com-varios-documentos-por-evento.md) (⏳ Proposto).

| Evento | Produtor (Command) | Consumidores | Payload (resumo) | Status |
|---|---|---|---|---|
| `iam.user.registered.v1` | iam · `RegisterUserCommand` | `iam.user-profile-projector`; `audit.personal-security-audit-log-projector` | `userId`, `name`, `email`, `locale` | 📝 Planejado |
| `iam.email_verification.requested.v1` | iam · `RegisterUserCommand`, `ResendVerificationEmailCommand` | `notifications.transactional-auth-emails-subscriber` | `userId`, `name`, `email`, `locale`, `verificationToken`, `expiresAt` | 📝 Planejado |
| `iam.user.email_verified.v1` | iam · `VerifyEmailCommand` | `iam.user-profile-projector`; `audit.personal-security-audit-log-projector` | `userId`, `email`, `verifiedAt` | 📝 Planejado |
| `iam.session.authenticated.v1` | iam · `AuthenticateWithPasswordCommand`, `VerifyMfaChallengeCommand`, `CancelAccountDeletionCommand` | `audit.personal-security-audit-log-projector` `[userId]` | `userId`, `sessionId`, `mfaVerified`, `ipAddress`, `userAgent` | 📝 Planejado |
| `iam.session.revoked.v1` | iam · `RefreshSessionTokenCommand` (reuso), `RevokeSessionCommand`, `RevokeOtherSessionsCommand` | `notifications.security-alerts-notification-subscriber` (se `TOKEN_REUSE_DETECTED`); `audit.personal-security-audit-log-projector` `[userId]` | `userId`, `sessionId`, `reason` | 📝 Planejado |
| `iam.mfa.email_otp_requested.v1` | iam · `SendMfaEmailOtpCommand` | `notifications.transactional-auth-emails-subscriber` | `userId`, `name`, `email`, `locale`, `otpCode`, `expiresAt` | 📝 Planejado |
| `iam.mfa.enabled.v1` | iam · `EnableMfaTotpCommand` | `iam.user-profile-projector` `[userId]`; `notifications.security-alerts-notification-subscriber`; `audit.personal-security-audit-log-projector` `[userId]` | `userId`, `method`, `enabledAt` | 📝 Planejado |
| `iam.mfa.disabled.v1` | iam · `DisableMfaCommand` | `iam.user-profile-projector` `[userId]`; `notifications.security-alerts-notification-subscriber`; `audit.personal-security-audit-log-projector` `[userId]` | `userId`, `disabledAt` | 📝 Planejado |
| `iam.password.reset_requested.v1` | iam · `RequestPasswordResetCommand` | `notifications.transactional-auth-emails-subscriber`; `audit.personal-security-audit-log-projector` `[userId]` (sem token) | `userId`, `name`, `email`, `locale`, `resetToken`, `expiresAt` | 📝 Planejado |
| `iam.password.changed.v1` | iam · `ResetPasswordCommand`, `ChangePasswordCommand` | `notifications.security-alerts-notification-subscriber`; `audit.personal-security-audit-log-projector` `[userId]` | `userId`, `changeType` (`RESET` \| `AUTHENTICATED_CHANGE`) | 📝 Planejado |
| `iam.user.updated.v1` | iam · `UpdateUserProfileCommand` | `iam.user-profile-projector`; `tenancy.member-profiles-projector`; `audit.personal-security-audit-log-projector` | `userId`, `name`, `avatarUrl`, `locale` | 📝 Planejado |
| `iam.user.deletion_requested.v1` | iam · `RequestAccountDeletionCommand` | `notifications.transactional-auth-emails-subscriber`; `audit.personal-security-audit-log-projector` | `userId`, `name`, `email`, `locale`, `deletionScheduledFor` | 📝 Planejado |
| `iam.user.deletion_canceled.v1` | iam · `CancelAccountDeletionCommand` | `notifications.transactional-auth-emails-subscriber`; `audit.personal-security-audit-log-projector` | `userId`, `name`, `email`, `locale`, `canceledAt` | 📝 Planejado |
| `iam.user.anonymized.v1` | iam · `AnonymizeExpiredAccountsCommand` | `iam.user-profile-projector` (apaga a view); `tenancy.on-user-anonymized-subscriber` (remove memberships); `tenancy.member-profiles-projector`; `notifications.on-user-anonymized-notifications-subscriber` (limpa inbox e preferências no PostgreSQL); `notifications.inbox-projector` † (apaga as views); `audit.personal-security-audit-log-projector` † (apaga os logs); `audit.organization-audit-log-projector` † (mascara o ator) | `userId`, `anonymizedAt` | 📝 Planejado |
| `tenancy.organization.created.v1` | tenancy · `CreateOrganizationCommand` | `billing.on-organization-created-subscriber` (cria assinatura `Free`); `billing.overview-projector`; `tenancy.organization-members-projector` †; `tenancy.member-profiles-projector` `[ownerUserId]`; `audit.organization-audit-log-projector` | `organizationId`, `name`, `slug`, `ownerUserId`, `requireMfa` | 📝 Planejado |
| `tenancy.organization.updated.v1` | tenancy · `UpdateOrganizationCommand` | `billing.overview-projector`; `tenancy.organization-members-projector` †; `audit.organization-audit-log-projector` | `organizationId`, `name`, `slug`, `requireMfa` | 📝 Planejado |
| `tenancy.organization.deleted.v1` | tenancy · `DeleteOrganizationCommand` | `billing.on-organization-deleted-subscriber` (cancela assinatura); `billing.overview-projector`; `tenancy.organization-members-projector` †; `tenancy.organization-roles-projector` †; `audit.organization-audit-log-projector` † (apaga os logs) | `organizationId`, `slug`, `deletedByUserId` | 📝 Planejado |
| `tenancy.role.updated.v1` | tenancy · `CreateOrganizationCommand`, `Create/Update/DeleteCustomRoleCommand` | `tenancy.organization-roles-projector` `[organizationId]` †; `audit.organization-audit-log-projector` `[organizationId]` | `organizationId`, `roleId`, `name`, `isSystemOwner`, `change` (`created`/`updated`/`deleted`), `permissions` | 📝 Planejado |
| `tenancy.member.roles_updated.v1` | tenancy · `AssignRolesToMemberCommand`, `TransferOwnershipCommand` | `tenancy.organization-members-projector` `[organizationId]` †; `tenancy.organization-roles-projector` `[organizationId]` †; `audit.organization-audit-log-projector` `[organizationId]` | `organizationId`, `userId`, `previousRoleIds`, `currentRoleIds` | 📝 Planejado |
| `tenancy.member.invited.v1` | tenancy · `InviteMemberCommand`, `ResendInviteCommand` | `notifications.organization-invite-email-subscriber`; `tenancy.organization-members-projector` `[organizationId]` †; `audit.organization-audit-log-projector` `[organizationId]` (sem token) | `organizationId`, `organizationName`, `inviteId`, `email`, `roleIds`, `invitedByUserId`, `inviteToken`, `locale`, `expiresAt` | 📝 Planejado |
| `tenancy.invite.canceled.v1` | tenancy · `CancelInviteCommand` | `tenancy.organization-members-projector` `[organizationId]` †; `audit.organization-audit-log-projector` `[organizationId]` | `organizationId`, `inviteId`, `email`, `canceledByUserId` | 📝 Planejado |
| `tenancy.member.accepted.v1` | tenancy · `AcceptInviteCommand` | `billing.overview-projector` `[organizationId]`; `notifications.team-activity-notification-subscriber`; `tenancy.organization-members-projector` `[organizationId]` †; `tenancy.member-profiles-projector` `[userId]`; `tenancy.organization-roles-projector` `[organizationId]` †; `audit.organization-audit-log-projector` `[organizationId]` | `organizationId`, `userId`, `inviteId`, `roleIds` | 📝 Planejado |
| `tenancy.member.removed.v1` | tenancy · `RemoveMemberCommand`, `LeaveOrganizationCommand`, `OnUserAnonymizedSubscriber` | `billing.overview-projector` `[organizationId]`; `tenancy.organization-members-projector` `[organizationId]` †; `tenancy.member-profiles-projector` `[userId]`; `tenancy.organization-roles-projector` `[organizationId]` †; `audit.organization-audit-log-projector` `[organizationId]` | `organizationId`, `userId`, `roleIds`, `reason` | 📝 Planejado |
| `billing.subscription.updated.v1` | billing · `OnOrganizationCreatedSubscriber`, `ChangeSubscriptionPlanCommand`, `CancelSubscriptionCommand`, `ReactivateSubscriptionCommand`, `ProcessPaymentWebhookCommand` | `billing.overview-projector` `[organizationId]`; `audit.organization-audit-log-projector` `[organizationId]` | `organizationId`, `subscriptionId`, `planCode`, `planName`, `pricingModel`, `status`, `cancelAtPeriodEnd`, `currentPeriodStart`, `currentPeriodEnd`, `quotas`, `features` | 📝 Planejado |
| `billing.invoice.paid.v1` | billing · `ProcessPaymentWebhookCommand` | `billing.overview-projector` `[organizationId]`; `audit.organization-audit-log-projector` `[organizationId]` | `organizationId`, `subscriptionId`, `invoiceId`, `provider`, `amountCents`, `currency`, `hostedInvoiceUrl`, `periodStart`, `periodEnd`, `paidAt` | 📝 Planejado |
| `billing.invoice.payment_failed.v1` | billing · `ProcessPaymentWebhookCommand` | `notifications.billing-alerts-notification-subscriber`; `billing.overview-projector` `[organizationId]`; `audit.organization-audit-log-projector` `[organizationId]` | `organizationId`, `subscriptionId`, `invoiceId`, `provider`, `amountCents`, `currency`, `hostedInvoiceUrl`, `reason`, `failedAt` | 📝 Planejado |
| `notifications.notification.created.v1` | notifications · `SendNotificationCommand` | `notifications.inbox-projector` `[recipientUserId]` † | `notificationId`, `recipientUserId`, `organizationId`, `category`, `type`, `titleI18nKey`, `bodyI18nKey`, `interpolationArgs`, `actionUrl`, `createdAt` | 📝 Planejado |
| `notifications.notification.read.v1` | notifications · `MarkNotificationAsReadCommand` | `notifications.inbox-projector` `[recipientUserId]` † | `notificationId`, `recipientUserId`, `readAt` | 📝 Planejado |
| `notifications.notifications.all_read.v1` | notifications · `MarkAllNotificationsAsReadCommand` | `notifications.inbox-projector` `[recipientUserId]` † | `recipientUserId`, `readAt` | 📝 Planejado |

Status: 📝 Planejado · 🚧 Em implementação · ✅ Publicado · 🗑️ Depreciado

