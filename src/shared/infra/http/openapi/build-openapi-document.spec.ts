import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenAPIObject } from "@nestjs/swagger";
import { afterEach, describe, expect, it } from "vitest";
import {
  readPackageVersion,
  withProblemDetails,
} from "./build-openapi-document";

const PROBLEM_REF = "#/components/schemas/ProblemDetails";
const SEMVER = /^\d+\.\d+\.\d+/u;

const documentWith = (paths: OpenAPIObject["paths"]): OpenAPIObject => ({
  components: { schemas: { WidgetDto: { type: "object" } } },
  info: { title: "Acme", version: "1.0.0" },
  openapi: "3.0.0",
  paths,
});

describe("withProblemDetails", () => {
  it("registers the error schemas next to the DTO schemas", () => {
    const { components } = withProblemDetails(documentWith({}));

    expect(Object.keys(components?.schemas ?? {})).toEqual([
      "WidgetDto",
      "ProblemDetails",
      "ValidationProblemDetails",
    ]);
  });

  it("adds a default error response to every operation and 400 only with input", () => {
    const { paths } = withProblemDetails(
      documentWith({
        "/widgets": {
          get: { parameters: [], responses: { 200: { description: "" } } },
          post: {
            requestBody: { content: {} },
            responses: { 201: { description: "" } },
          },
        },
        "/widgets/{id}": {
          delete: {
            parameters: [{ in: "path", name: "id" }],
            responses: {},
          },
        },
      })
    );

    const list = paths["/widgets"]?.get?.responses;
    const create = paths["/widgets"]?.post?.responses;
    const remove = paths["/widgets/{id}"]?.delete?.responses;
    expect(JSON.stringify(list?.default)).toContain(PROBLEM_REF);
    expect(list).not.toHaveProperty("400");
    expect(list).toHaveProperty("200");
    expect(JSON.stringify(create?.["400"])).toContain(
      "ValidationProblemDetails"
    );
    expect(JSON.stringify(remove?.["400"])).toContain(
      "ValidationProblemDetails"
    );
  });

  it("keeps a response the operation already declares", () => {
    const declared = { description: "custom" };
    const { paths } = withProblemDetails(
      documentWith({
        "/x": {
          post: {
            requestBody: { content: {} },
            responses: { 400: declared, default: declared },
          },
        },
      })
    );

    expect(paths["/x"]?.post?.responses).toEqual({
      400: declared,
      default: declared,
    });
  });

  it("works on a document without components", () => {
    const { components } = withProblemDetails({
      info: { title: "Acme", version: "1.0.0" },
      openapi: "3.0.0",
      paths: {},
    });

    expect(components?.schemas).toHaveProperty("ProblemDetails");
  });
});

describe("readPackageVersion", () => {
  let dir = "";

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  const withPackageJson = (content: object): string => {
    dir = mkdtempSync(join(tmpdir(), "package-version-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify(content));
    return dir;
  };

  it("reads the version of the package.json in the given folder", () => {
    expect(readPackageVersion(withPackageJson({ version: "1.2.3" }))).toBe(
      "1.2.3"
    );
  });

  it("falls back to 0.0.0 when there is no string version", () => {
    expect(readPackageVersion(withPackageJson({ name: "x" }))).toBe("0.0.0");
  });

  it("reads the project package.json by default", () => {
    expect(readPackageVersion()).toMatch(SEMVER);
  });
});
