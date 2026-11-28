import { join } from "node:path";
import { Module } from "@nestjs/common";
import { AcceptLanguageResolver, I18nModule } from "nestjs-i18n";

/** Language used when `Accept-Language` is missing or not supported. */
export const FALLBACK_LANGUAGE = "en";

/** Folder with one sub-folder per language; `en/errors/common.json` → `errors.common.*`. */
// biome-ignore lint/correctness/noGlobalDirnameFilename: the build emits CommonJS (.swcrc), where `import.meta.dirname` does not exist; `__dirname` resolves to `src/` in tests and `dist/` in production.
export const LOCALES_PATH = join(__dirname, "locales");

/**
 * `nestjs-i18n` setup. The language comes only from `Accept-Language`
 * (`pt*` → `pt-BR`, `en*` → `en`, anything else → `en`).
 * `logging: false`: HTTP logs are the canonical line (ADR-0013).
 */
@Module({
  imports: [
    I18nModule.forRoot({
      fallbackLanguage: FALLBACK_LANGUAGE,
      fallbacks: {
        "en-*": "en",
        pt: "pt-BR",
        "pt-*": "pt-BR",
      },
      loaderOptions: {
        includeSubfolders: true,
        path: LOCALES_PATH,
        watch: false,
      },
      logging: false,
      resolvers: [AcceptLanguageResolver],
    }),
  ],
})
export class I18nConfigModule {}
