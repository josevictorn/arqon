/**
 * Content of a view document, without `_id`: the base classes set it, from the
 * `orderingKey` or from the `eventId` (ADR-0039, item 7).
 */
export type ViewContent = object & { readonly _id?: never };

/** A document as the base classes write it. */
export interface ViewDocument {
  readonly _id: string;
}
