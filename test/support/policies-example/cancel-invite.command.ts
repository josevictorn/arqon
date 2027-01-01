import { subject } from "@casl/ability";
import type { AppAbility } from "@/shared/application/auth/app-ability";
import { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import type { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import {
  NotAllowedError,
  ResourceNotFoundError,
} from "@/shared/core/errors/common-errors";
import { type Either, left, right } from "@/shared/core/logic/either";

export interface ExampleInviteProps {
  readonly amountCents: number;
  readonly createdById: UniqueEntityID;
  readonly organizationId: UniqueEntityID;
  status: string;
}

export class ExampleInvite extends AggregateRoot<ExampleInviteProps> {
  static create(props: ExampleInviteProps): ExampleInvite {
    return new ExampleInvite({ ...props });
  }

  get amountCents(): number {
    return this.props.amountCents;
  }

  get createdById(): UniqueEntityID {
    return this.props.createdById;
  }

  get organizationId(): UniqueEntityID {
    return this.props.organizationId;
  }

  get status(): string {
    return this.props.status;
  }

  cancel(): void {
    this.props.status = "CANCELED";
  }
}

export abstract class ExampleInvitesRepository {
  abstract findById(key: {
    inviteId: string;
    organizationId: string;
  }): Promise<ExampleInvite | null>;
}

/**
 * The values the rules can name. CASL compares plain values, so the ids go as
 * text; a new object, because `subject()` marks the one it receives.
 */
const inviteSubject = (invite: ExampleInvite) =>
  subject("Invite", {
    amountCents: invite.amountCents,
    createdById: invite.createdById.toString(),
    organizationId: invite.organizationId.toString(),
    status: invite.status,
  });

/**
 * Example of the second level of authorization (T5.06c): `@CheckPolicies()`
 * told that the member may try; here the conditions decide on this invite.
 * Reduced to the check: a real command also saves, inside the `UnitOfWork`.
 */
export class ExampleCancelInviteCommand {
  constructor(private readonly invites: ExampleInvitesRepository) {}

  async execute({
    ability,
    inviteId,
    organizationId,
  }: {
    readonly ability: AppAbility;
    readonly inviteId: string;
    readonly organizationId: string;
  }): Promise<Either<NotAllowedError | ResourceNotFoundError, void>> {
    const invite = await this.invites.findById({ inviteId, organizationId });
    if (invite === null) {
      return left(new ResourceNotFoundError("Invite", inviteId));
    }
    if (ability.cannot("delete", inviteSubject(invite))) {
      return left(new NotAllowedError());
    }
    invite.cancel();
    return right(undefined);
  }
}
