import type { WidgetReadModel } from "../read-models/widget.read-model";
import type { WidgetKey } from "./widgets.repository";

/** Read side (MongoDB). */
export abstract class WidgetReadRepository {
  abstract findById(key: WidgetKey): Promise<WidgetReadModel | null>;
}
