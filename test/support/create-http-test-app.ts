import type { ModuleMetadata } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { EnvService } from "@/shared/infra/config/env.service";
import { configureHttpApp } from "@/shared/infra/http/bootstrap/configure-http-app";
import { createFastifyAdapter } from "@/shared/infra/http/bootstrap/create-fastify-adapter";
import { AppModule } from "../../src/app.module";

/**
 * Boots the real `AppModule` (plus `extraImports`) with the same HTTP setup as
 * `main.ts`: Fastify adapter, Helmet, CORS and the Problem Details filter.
 */
export const createHttpTestApp = async (
  extraImports: NonNullable<ModuleMetadata["imports"]> = []
): Promise<NestFastifyApplication> => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, ...extraImports],
  }).compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    createFastifyAdapter({
      TRUST_PROXY: moduleRef.get(EnvService).get("TRUST_PROXY"),
    })
  );
  await configureHttpApp(app);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
};
