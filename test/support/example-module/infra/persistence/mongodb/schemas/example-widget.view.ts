import type { ViewDefinition } from "@/shared/infra/database/mongodb/view-definition";

export const EXAMPLE_WIDGET_VIEW = "example_widget_views";

/** Content of a document; its `_id` is the widget id. */
export interface ExampleWidgetView {
  readonly organizationId: string;
  readonly title: string;
}

export const exampleWidgetViewDefinition: ViewDefinition = {
  collection: EXAMPLE_WIDGET_VIEW,
  indexes: [{ key: { organizationId: 1 }, name: "organizationId" }],
};
