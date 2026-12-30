import { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import type { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";

export interface WidgetProps {
  readonly organizationId: string;
  title: string;
}

export class Widget extends AggregateRoot<WidgetProps> {
  static create(props: WidgetProps): Widget {
    return new Widget({ ...props });
  }

  static restore(
    props: WidgetProps,
    id: UniqueEntityID,
    version: number
  ): Widget {
    return new Widget({ ...props }, id, version);
  }

  get organizationId(): string {
    return this.props.organizationId;
  }

  get title(): string {
    return this.props.title;
  }

  rename(title: string): void {
    this.props.title = title;
  }
}
