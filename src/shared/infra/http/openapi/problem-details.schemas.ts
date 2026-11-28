import type { SchemaObject } from "@nestjs/swagger";
import { z } from "zod";

/**
 * OpenAPI contract of the error body (ADR-0029). Written in Zod so the
 * documented schema can be checked against what `buildProblemDetails` really
 * returns (see the spec next to this file).
 */
export const validationErrorItemSchema = z
  .object({
    code: z
      .string()
      .describe("Code of the Zod issue, e.g. `invalid_type`, `too_small`"),
    message: z.string().describe("Zod message of the issue (untranslated)"),
    path: z
      .string()
      .describe("Dot-notation path of the field, e.g. `items.0.sku`"),
  })
  .strict();

export const problemDetailsSchema = z
  .object({
    code: z
      .string()
      .describe("Stable error code, e.g. `COMMON.RESOURCE_NOT_FOUND`"),
    correlationId: z
      .string()
      .nullable()
      .describe("Correlation id of the request (`x-correlation-id`)"),
    detail: z
      .string()
      .describe("Message for the end user, translated by `Accept-Language`"),
    instance: z.string().describe("Request path, without the query string"),
    status: z.int().min(400).max(599).describe("HTTP status code"),
    timestamp: z.iso.datetime().describe("When the error happened (UTC)"),
    title: z
      .string()
      .describe("Standard reason phrase of the status (untranslated)"),
    traceId: z
      .string()
      .nullable()
      .describe("OpenTelemetry trace id, to find the canonical log line"),
    type: z.literal("about:blank"),
  })
  .strict()
  .describe("Error body (RFC 9457 Problem Details, ADR-0029)");

export const validationProblemDetailsSchema = problemDetailsSchema
  .extend({
    code: z.literal("COMMON.VALIDATION_FAILED"),
    errors: z.array(validationErrorItemSchema),
    status: z.literal(400),
  })
  .strict()
  .describe("Request that does not match the DTO schema (body, query, params)");

export const PROBLEM_DETAILS_SCHEMA_NAME = "ProblemDetails";
export const VALIDATION_PROBLEM_DETAILS_SCHEMA_NAME =
  "ValidationProblemDetails";

/** OpenAPI 3.0 schema object of a Zod schema (the version `@nestjs/swagger` emits). */
export const toOpenApiSchema = (schema: z.ZodType): SchemaObject => {
  const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(schema, {
    target: "openapi-3.0",
  });
  return jsonSchema as SchemaObject;
};
