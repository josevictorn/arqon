import type { ModuleMetadata } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { type CreateTestAppOptions, createTestApp } from "./create-test-app";

export type HttpTestAppOptions = Omit<CreateTestAppOptions, "imports">;

/**
 * @deprecated Use `createTestApp({ imports, ... })` (T3.11). Kept until the
 * older e2e files are migrated.
 */
export const createHttpTestApp = async (
  extraImports: NonNullable<ModuleMetadata["imports"]> = [],
  options: HttpTestAppOptions = {}
): Promise<NestFastifyApplication> => {
  const { app } = await createTestApp({ ...options, imports: extraImports });
  return app;
};
