import type { Widget } from "../../domain/entities/widget";

export interface WidgetKey {
  readonly organizationId: string;
  readonly widgetId: string;
}

/** Write side (PostgreSQL). */
export abstract class WidgetsRepository {
  abstract findById(key: WidgetKey): Promise<Widget | null>;

  /** Inserts a new widget; updates a known one only at the version it was read. */
  abstract save(widget: Widget): Promise<void>;
}
