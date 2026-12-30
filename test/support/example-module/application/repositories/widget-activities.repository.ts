export interface WidgetActivity {
  readonly eventId: string;
  readonly organizationId: string;
  readonly title: string;
  readonly widgetId: string;
}

export abstract class WidgetActivitiesRepository {
  abstract add(activity: WidgetActivity): Promise<void>;
}
