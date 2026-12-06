export interface HttpErrorContext {
  readonly code: string;
  readonly exception: unknown;
  readonly i18nKey: string;
  readonly status: number;
}

const contexts = new WeakMap<object, HttpErrorContext>();

export const setHttpErrorContext = (
  request: object,
  context: HttpErrorContext
): void => {
  contexts.set(request, context);
};

export const getHttpErrorContext = (
  request: object
): HttpErrorContext | undefined => contexts.get(request);
