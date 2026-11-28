import { ZodValidationException } from "nestjs-zod";

/** One item of the `errors` member of `COMMON.VALIDATION_FAILED` (ADR-0029). */
export interface ValidationErrorItem {
  /** Code of the Zod issue (`invalid_type`, `too_small`, `invalid_format`...). */
  readonly code: string;
  /** Zod message, untranslated (translating it is out of scope of T3.04). */
  readonly message: string;
  /** Dot-notation path inside the validated source (`address.zipCode`, `items.0.sku`); `""` for the root. */
  readonly path: string;
}

interface ZodIssueLike {
  readonly code: unknown;
  readonly message: unknown;
  readonly path: unknown;
}

const isIssueLike = (value: unknown): value is ZodIssueLike =>
  typeof value === "object" &&
  value !== null &&
  "code" in value &&
  "message" in value &&
  "path" in value;

const issuesOf = (error: unknown): readonly unknown[] => {
  if (typeof error !== "object" || error === null || !("issues" in error)) {
    return [];
  }
  return Array.isArray(error.issues) ? error.issues : [];
};

const pathOf = (path: unknown): string =>
  Array.isArray(path) ? path.map((key) => String(key)).join(".") : "";

/**
 * `errors` of a `ZodValidationException`. `nestjs-zod` types the Zod error as
 * `unknown` (it supports Zod 3 and 4), so each issue is narrowed here.
 */
export const validationErrorItemsOf = (
  exception: ZodValidationException
): ValidationErrorItem[] =>
  issuesOf(exception.getZodError())
    .filter(isIssueLike)
    .map((issue) => ({
      code: String(issue.code),
      message: String(issue.message),
      path: pathOf(issue.path),
    }));
