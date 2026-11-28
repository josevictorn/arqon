import { describe, expect, it } from "vitest";
import { buildProblemDetails } from "@/shared/infra/http/errors/problem-details";
import {
  problemDetailsSchema,
  toOpenApiSchema,
  validationProblemDetailsSchema,
} from "./problem-details.schemas";

const input = {
  code: "COMMON.RESOURCE_NOT_FOUND",
  detail: "User 'u-1' was not found.",
  status: 404,
  url: "/users/u-1",
};

describe("Problem Details OpenAPI schemas", () => {
  it("documents exactly what buildProblemDetails returns", () => {
    expect(
      problemDetailsSchema.safeParse(buildProblemDetails(input)).success
    ).toBe(true);
  });

  it("documents the validation body, errors included", () => {
    const body = buildProblemDetails({
      code: "COMMON.VALIDATION_FAILED",
      detail: "The request is invalid.",
      errors: [{ code: "too_small", message: "Too small", path: "name" }],
      status: 400,
      url: "/widgets",
    });

    expect(validationProblemDetailsSchema.safeParse(body).success).toBe(true);
    expect(problemDetailsSchema.safeParse(body).success).toBe(false);
  });

  it("emits an OpenAPI 3.0 schema object (nullable, no $schema)", () => {
    const schema = toOpenApiSchema(problemDetailsSchema);

    expect(schema).not.toHaveProperty("$schema");
    expect(schema).toMatchObject({
      additionalProperties: false,
      properties: { correlationId: { nullable: true, type: "string" } },
      type: "object",
    });
  });
});
