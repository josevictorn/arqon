import { faker } from "@faker-js/faker";
import { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import type { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { fakeEntityId, fakeUuidV7 } from "./fake-ids";

export interface TestWidgetProps {
  name: string;
  organizationId: string;
  quantity: number;
}

/**
 * Aggregate that exists only to show the factory pattern (T3.11). Real
 * aggregates get their factories in their own module tasks.
 */
export class TestWidget extends AggregateRoot<TestWidgetProps> {
  static restore(
    props: TestWidgetProps,
    id: UniqueEntityID,
    version = 0
  ): TestWidget {
    return new TestWidget(props, id, version);
  }

  get name(): string {
    return this.props.name;
  }

  get organizationId(): string {
    return this.props.organizationId;
  }

  get quantity(): number {
    return this.props.quantity;
  }
}

export interface TestWidgetOverrides extends Partial<TestWidgetProps> {
  readonly id?: UniqueEntityID;
  readonly version?: number;
}

/**
 * Factory pattern: `makeX(overrides?)` returns a valid aggregate with `faker`
 * data. `faker` is seeded per test (`test/support/faker-seed.ts`), so the same
 * test always builds the same widget, id included.
 */
export const makeTestWidget = (
  overrides: TestWidgetOverrides = {}
): TestWidget => {
  const { id, version, ...props } = overrides;
  return TestWidget.restore(
    {
      name: faker.commerce.productName(),
      organizationId: fakeUuidV7(),
      quantity: faker.number.int({ max: 100, min: 1 }),
      ...props,
    },
    id ?? fakeEntityId(),
    version
  );
};
