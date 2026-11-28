import { Global, Module } from "@nestjs/common";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { DomainEventDispatcher } from "@/shared/core/events/domain-event-dispatcher";
import { PrismaUnitOfWork } from "./prisma/prisma-unit-of-work";

/**
 * One `DomainEventDispatcher` for the whole app (ADR-0025, item 4): it holds
 * only handlers, fixed after boot. Subscribers inject it and register in
 * `onModuleInit`. Commands inject `UnitOfWork` (ADR-0030).
 *
 * Needs `PrismaModule` and `RequestContextModule` (both global).
 */
@Global()
@Module({
  exports: [DomainEventDispatcher, UnitOfWork],
  providers: [
    {
      provide: DomainEventDispatcher,
      useFactory: () => new DomainEventDispatcher(),
    },
    { provide: UnitOfWork, useClass: PrismaUnitOfWork },
  ],
})
export class UnitOfWorkModule {}
