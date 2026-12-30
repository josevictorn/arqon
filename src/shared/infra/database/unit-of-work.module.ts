import { Global, Module } from "@nestjs/common";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { DomainEventDispatcher } from "@/shared/core/events/domain-event-dispatcher";
import { PrismaUnitOfWork } from "./prisma/prisma-unit-of-work";

/**
 * One `DomainEventDispatcher` for the whole app (ADR-0025, item 4): it holds
 * only handlers, fixed after boot. Subscribers inject it and register in
 * `onModuleInit`. Commands inject `UnitOfWork` (ADR-0030).
 * `PrismaUnitOfWork` is exported only for the `EventDeliveryExecutor`, which
 * needs `executeWithTimeout`.
 *
 * Needs `PrismaModule`, `RequestContextModule` and `MessagingModule` (all
 * global). The consumers are known after `onModuleInit`: writing an Integration
 * Event before that throws `SubscriptionsNotReadyError` and rolls back. Use
 * `onApplicationBootstrap` instead.
 */
@Global()
@Module({
  exports: [DomainEventDispatcher, PrismaUnitOfWork, UnitOfWork],
  providers: [
    {
      provide: DomainEventDispatcher,
      useFactory: () => new DomainEventDispatcher(),
    },
    PrismaUnitOfWork,
    { provide: UnitOfWork, useExisting: PrismaUnitOfWork },
  ],
})
export class UnitOfWorkModule {}
