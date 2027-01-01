import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { INestApplication } from "@nestjs/common";
import {
  DocumentBuilder,
  type OpenAPIObject,
  type OperationObject,
  type PathItemObject,
  type ReferenceObject,
  type ResponseObject,
  type SchemaObject,
  SwaggerModule,
} from "@nestjs/swagger";
import { cleanupOpenApiDoc } from "nestjs-zod";
import {
  PROBLEM_DETAILS_SCHEMA_NAME,
  problemDetailsSchema,
  toOpenApiSchema,
  VALIDATION_PROBLEM_DETAILS_SCHEMA_NAME,
  validationProblemDetailsSchema,
} from "./problem-details.schemas";

export interface OpenApiDocumentInfo {
  readonly title: string;
  readonly version: string;
}

/** Name of the Bearer (JWT) security scheme. */
export const BEARER_SECURITY_SCHEME = "bearer";
/** Name of the active-tenant header security scheme (ADR-0016). */
export const ORGANIZATION_SECURITY_SCHEME = "organization";
export const ORGANIZATION_HEADER = "X-Organization-Id";

const HTTP_METHODS = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
] as const;

/** Media type of every error response (RFC 9457). */
const PROBLEM_JSON_MEDIA_TYPE = "application/problem+json";

const schemaRef = (name: string): ReferenceObject => ({
  $ref: `#/components/schemas/${name}`,
});

const problemResponse = (
  description: string,
  schema: SchemaObject | ReferenceObject
): ResponseObject => ({
  content: { [PROBLEM_JSON_MEDIA_TYPE]: { schema } },
  description,
});

const DEFAULT_ERROR_RESPONSE = problemResponse(
  "Error (Problem Details, ADR-0029)",
  schemaRef(PROBLEM_DETAILS_SCHEMA_NAME)
);

const BAD_REQUEST_RESPONSE = problemResponse(
  "Invalid request: `COMMON.VALIDATION_FAILED` (with `errors`) or `COMMON.MALFORMED_REQUEST`",
  {
    anyOf: [
      schemaRef(VALIDATION_PROBLEM_DETAILS_SCHEMA_NAME),
      schemaRef(PROBLEM_DETAILS_SCHEMA_NAME),
    ],
  }
);

const hasInput = (operation: OperationObject): boolean =>
  operation.requestBody !== undefined ||
  (operation.parameters?.length ?? 0) > 0;

const withErrorResponses = (operation: OperationObject): OperationObject => ({
  ...operation,
  responses: {
    ...(hasInput(operation) ? { 400: BAD_REQUEST_RESPONSE } : {}),
    default: DEFAULT_ERROR_RESPONSE,
    ...operation.responses,
  },
});

const withPathErrorResponses = (item: PathItemObject): PathItemObject => {
  const next: PathItemObject = { ...item };
  for (const method of HTTP_METHODS) {
    const operation = item[method];
    if (operation !== undefined) {
      next[method] = withErrorResponses(operation);
    }
  }
  return next;
};

export const withProblemDetails = (document: OpenAPIObject): OpenAPIObject => ({
  ...document,
  components: {
    ...document.components,
    schemas: {
      ...document.components?.schemas,
      [PROBLEM_DETAILS_SCHEMA_NAME]: toOpenApiSchema(problemDetailsSchema),
      [VALIDATION_PROBLEM_DETAILS_SCHEMA_NAME]: toOpenApiSchema(
        validationProblemDetailsSchema
      ),
    },
  },
  paths: Object.fromEntries(
    Object.entries(document.paths).map(([path, item]) => [
      path,
      withPathErrorResponses(item),
    ])
  ),
});

/** OpenAPI document of every controller: schemas come only from the Zod DTOs. */
export const buildOpenApiDocument = (
  app: INestApplication,
  info: OpenApiDocumentInfo
): OpenAPIObject => {
  const config = new DocumentBuilder()
    .setTitle(info.title)
    .setVersion(info.version)
    .addBearerAuth(
      { bearerFormat: "JWT", scheme: "bearer", type: "http" },
      BEARER_SECURITY_SCHEME
    )
    // Every operation needs login; `@Public()` overrides it (ADR-0042).
    .addSecurityRequirements(BEARER_SECURITY_SCHEME)
    .addApiKey(
      {
        description: "Active organization (tenant) of the request (ADR-0016)",
        in: "header",
        name: ORGANIZATION_HEADER,
        type: "apiKey",
      },
      ORGANIZATION_SECURITY_SCHEME
    )
    .build();
  return withProblemDetails(
    cleanupOpenApiDoc(SwaggerModule.createDocument(app, config))
  );
};

interface PackageJson {
  readonly version?: unknown;
}

/** `version` of the `package.json` in `cwd` (the API is always started from the project root). */
export const readPackageVersion = (cwd: string = process.cwd()): string => {
  const { version }: PackageJson = JSON.parse(
    readFileSync(resolve(cwd, "package.json"), "utf8")
  );
  return typeof version === "string" ? version : "0.0.0";
};
