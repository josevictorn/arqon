import type { KeyObject } from "node:crypto";
import { z } from "zod";
import {
  isKeyPair,
  parseEd25519PrivateKey,
  parseEd25519PublicKey,
} from "./ed25519-keys";
import { type Duration, parseDuration } from "./parse-duration";

export const NODE_ENVS = ["development", "test", "production"] as const;
export const LOG_LEVELS = [
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
  "silent",
] as const;
/** `OTEL_LOGS_EXPORTER` values the app supports (ADR-0034). */
export const OTEL_LOGS_EXPORTERS = ["otlp", "none"] as const;
/** Entrypoint of the process: `main.ts` or `main.worker.ts` (T4.03a). */
export const PROCESS_ROLES = ["api", "worker"] as const;

/**
 * What each payment provider needs; it is configured only with all of them
 * (ADR-0043). `ASAAS_BASE_URL` has no default, so that production never talks
 * to the sandbox by accident.
 */
export const PAYMENT_PROVIDER_ENV = {
  asaas: ["ASAAS_API_KEY", "ASAAS_BASE_URL", "ASAAS_WEBHOOK_TOKEN"],
  stripe: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
} as const;

export type NodeEnv = (typeof NODE_ENVS)[number];
export type LogLevel = (typeof LOG_LEVELS)[number];
export type OtelLogsExporter = (typeof OTEL_LOGS_EXPORTERS)[number];

/** ADR-0013 §4.2: `info` in prod, `debug` in dev, `silent` in test. */
const DEFAULT_LOG_LEVEL: Readonly<Record<NodeEnv, LogLevel>> = {
  development: "debug",
  production: "info",
  test: "silent",
};

/**
 * ADR-0034: OTLP logs on in dev (`otel-lgtm`), off in test and production
 * (where the derived project picks OTLP or an agent reading stdout).
 */
const DEFAULT_OTEL_LOGS_EXPORTER: Readonly<Record<NodeEnv, OtelLogsExporter>> =
  {
    development: "otlp",
    production: "none",
    test: "none",
  };

const DEFAULT_PORT = 3000;
const DEFAULT_WORKER_PORT = 3100;
const MAX_PORT = 65_535;
const DEFAULT_LOG_SLOW_THRESHOLD_MS = 500;
const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 1000;
const DEFAULT_EVENT_DELIVERY_MAX_ATTEMPTS = 10;
const DEFAULT_EVENT_HANDLER_TIMEOUT_MS = 30_000;
const DEFAULT_EVENT_WORKER_CONCURRENCY = 4;
const DEFAULT_EVENT_WORKER_POLL_INTERVAL_MS = 5000;
const DEFAULT_OUTBOX_RETENTION_DAYS = 7;
const DEFAULT_RATE_LIMIT_LIMIT = 100;
const DEFAULT_RATE_LIMIT_TTL_MS = 60_000;
const DEFAULT_RATE_LIMIT_ORG_RPM = 600;

/** Kebab-case project slug (ADR-0012), e.g. `acme-cloud`. */
const SLUG_PATTERN = /^[a-z][a-z0-9-]*$/u;
/** 32 bytes in hex: the AES-256 key. */
const AES_256_KEY_PATTERN = /^[0-9a-f]{64}$/iu;
/** The boot stops with it, so it says how to fix an `.env` older than the key. */
const MFA_ENCRYPTION_KEY_MESSAGE =
  "Expected 64 hex characters (32 bytes); generate it with the command in .env.example";
/** No `:` nor `,`: they separate the entries of `JWT_PREVIOUS_PUBLIC_KEYS`. */
const JWT_KEY_ID_PATTERN = /^[\w.-]+$/u;
const JWT_KEYS_HINT = "generate the JWT keys with the command in .env.example";
const JWT_KEY_ID_MESSAGE = `Expected letters, digits, ".", "_" or "-"; ${JWT_KEYS_HINT}`;
const JWT_PRIVATE_KEY_MESSAGE = `Expected an Ed25519 private key (PKCS#8 PEM in base64); ${JWT_KEYS_HINT}`;
const JWT_PUBLIC_KEY_MESSAGE = `Expected an Ed25519 public key (SPKI PEM in base64); ${JWT_KEYS_HINT}`;
const JWT_PREVIOUS_PUBLIC_KEYS_MESSAGE =
  "Expected <kid>:<key>, with an Ed25519 public key (SPKI PEM in base64)";
const DURATION_MESSAGE =
  'Expected a duration of whole seconds, such as "15m" or "7d"';
/** Added in T5.02: the boot stops without them, so it says where they are. */
const S3_MESSAGE = "Required; copy the S3_* variables from .env.example";
/** Added in T5.03a, for the same reason. */
const MAIL_MESSAGE =
  "Required; copy the SMTP_* and MAIL_FROM variables from .env.example";
const MAIL_FROM_MESSAGE = `Expected "Name <address>" or an address. ${MAIL_MESSAGE}`;
/** `Acme <no-reply@acme.test>` or `no-reply@acme.test`, a single one. */
const MAIL_FROM_PATTERN =
  /^(?:[^<>\r\n]*<[^\s<>@,]+@[^\s<>@,]+>|[^\s<>@,]+@[^\s<>@,]+)$/u;
/** Added in T5.03b, for the same reason. */
const APP_WEB_URL_MESSAGE =
  "Required: base URL of the frontend; copy APP_WEB_URL from .env.example";
const ASAAS_WEBHOOK_TOKEN_PATTERN = /^\S{32,255}$/u;
const ASAAS_WEBHOOK_TOKEN_MESSAGE =
  "Expected 32 to 255 characters without spaces";
const TRAILING_SLASHES = /\/+$/u;
const MS_PER_SECOND = 1000;
const HTTP_PROTOCOL = /^https?$/u;
const POSTGRES_PROTOCOL = /^postgres(?:ql)?$/u;
const REDIS_PROTOCOL = /^rediss?$/u;
/** Zero or more `segment:` groups, e.g. `staging:` or `test:3:0f9c…:`. */
const REDIS_KEY_NAMESPACE_PATTERN = /^(?:[a-z0-9_-]+:)*$/u;
/**
 * Prefix check instead of `z.url()`: the WHATWG URL parser rejects valid
 * multi-host replica set URIs such as `mongodb://h1:27017,h2:27017/db`.
 */
const MONGODB_URI_PATTERN = /^mongodb(?:\+srv)?:\/\/\S+$/u;

/** `"a, b,,c"` → `["a", "b", "c"]`, each item validated by `item`. */
const commaSeparated = <T extends z.ZodType<unknown, string>>(item: T) =>
  z
    .string()
    .transform((value) =>
      value
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    )
    .pipe(z.array(item));

/** `"15m"` → 900: a duration with a unit, in seconds. */
const durationInSeconds = z.string().transform((value, context) => {
  try {
    const seconds = parseDuration(value as Duration) / MS_PER_SECOND;
    if (Number.isInteger(seconds)) {
      return seconds;
    }
  } catch {
    // Reported below: the `RangeError` carries the received value.
  }
  context.addIssue({ code: "custom", message: DURATION_MESSAGE });
  return z.NEVER;
});

/** A key of the env as a `KeyObject`, which never prints its material. */
const ed25519Key = (
  parse: (encoded: string) => KeyObject | undefined,
  message: string
) =>
  z.string({ error: message }).transform((encoded, context) => {
    const key = parse(encoded);
    if (key === undefined) {
      context.addIssue({ code: "custom", message });
      return z.NEVER;
    }
    return key;
  });

/** `KEY=` in the env is the same as no `KEY`. */
const emptyAsUnset = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema);

const paymentCredential = emptyAsUnset(z.string().optional());

/** The rules of Asaas for the token that it sends with each webhook. */
const asaasWebhookToken = emptyAsUnset(
  z
    .string()
    .regex(ASAAS_WEBHOOK_TOKEN_PATTERN, { error: ASAAS_WEBHOOK_TOKEN_MESSAGE })
    .optional()
);

const s3Setting = z.string({ error: S3_MESSAGE }).min(1, { error: S3_MESSAGE });

const jwtKeyIdSchema = z
  .string({ error: JWT_KEY_ID_MESSAGE })
  .regex(JWT_KEY_ID_PATTERN, { error: JWT_KEY_ID_MESSAGE });
const jwtPublicKeySchema = ed25519Key(
  parseEd25519PublicKey,
  JWT_PUBLIC_KEY_MESSAGE
);

/** `"<kid>:<public key>"`. */
const previousPublicKeySchema = z.string().transform((entry, context) => {
  const [keyId = "", encoded = "", ...rest] = entry.split(":");
  const publicKey = parseEd25519PublicKey(encoded);
  if (
    rest.length > 0 ||
    !JWT_KEY_ID_PATTERN.test(keyId) ||
    publicKey === undefined
  ) {
    context.addIssue({
      code: "custom",
      message: JWT_PREVIOUS_PUBLIC_KEYS_MESSAGE,
    });
    return z.NEVER;
  }
  return { keyId, publicKey };
});

export const envSchema = z
  .object({
    API_DOCS_ENABLED: z.stringbool().optional(),
    APP_NAME: z.string().trim().min(1),
    APP_SLUG: z.string().regex(SLUG_PATTERN),
    /** Base of the links in the e-mails (ADR-0044); no final `/`. */
    APP_WEB_URL: z
      .url({ error: APP_WEB_URL_MESSAGE, protocol: HTTP_PROTOCOL })
      .transform((url) => url.replace(TRAILING_SLASHES, "")),
    ASAAS_API_KEY: paymentCredential,
    /** Sandbox or production; no final `/`. */
    ASAAS_BASE_URL: emptyAsUnset(
      z
        .url({ protocol: HTTP_PROTOCOL })
        .transform((url) => url.replace(TRAILING_SLASHES, ""))
        .optional()
    ),
    ASAAS_WEBHOOK_TOKEN: asaasWebhookToken,
    CORS_ORIGINS: commaSeparated(z.url({ protocol: HTTP_PROTOCOL })),
    /**
     * Direct connection for the `LISTEN` of the delivery worker (ADR-0039);
     * `DATABASE_URL` by default. Needed when that one goes through PgBouncer.
     */
    DATABASE_LISTEN_URL: z.url({ protocol: POSTGRES_PROTOCOL }).optional(),
    DATABASE_URL: z.url({ protocol: POSTGRES_PROTOCOL }),
    /** Attempts of an event delivery before it becomes `FAILED` (ADR-0039). */
    EVENT_DELIVERY_MAX_ATTEMPTS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_EVENT_DELIVERY_MAX_ATTEMPTS),
    /** Timeout of an event handler; the lease of a delivery derives from it. */
    EVENT_HANDLER_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_EVENT_HANDLER_TIMEOUT_MS),
    /** Deliveries each process runs at once; each one holds a connection. */
    EVENT_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_EVENT_WORKER_CONCURRENCY),
    /** Wait of the delivery worker between two looks at an empty queue. */
    EVENT_WORKER_POLL_INTERVAL_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_EVENT_WORKER_POLL_INTERVAL_MS),
    /** Timeout of each `/health/ready` check (T3.08c); a slower one is `down`. */
    HEALTH_CHECK_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_HEALTH_CHECK_TIMEOUT_MS),
    /** Lifetime of the access token, in seconds once parsed (ADR-0015). */
    JWT_ACCESS_EXPIRES_IN: durationInSeconds.prefault("15m"),
    /** `kid` of the active key pair. */
    JWT_KEY_ID: jwtKeyIdSchema,
    /** Keys that only verify, during a rotation: `kid:key,kid:key`. */
    JWT_PREVIOUS_PUBLIC_KEYS: commaSeparated(previousPublicKeySchema).default(
      []
    ),
    JWT_PRIVATE_KEY: ed25519Key(
      parseEd25519PrivateKey,
      JWT_PRIVATE_KEY_MESSAGE
    ),
    JWT_PUBLIC_KEY: jwtPublicKeySchema,
    /** Lifetime of the refresh token, in seconds once parsed (ADR-0015). */
    JWT_REFRESH_EXPIRES_IN: durationInSeconds.prefault("7d"),
    LOG_LEVEL: z.enum(LOG_LEVELS).optional(),
    LOG_READ_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(1),
    LOG_SLOW_THRESHOLD_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_LOG_SLOW_THRESHOLD_MS),
    /** Sender of every e-mail. */
    MAIL_FROM: z
      .string({ error: MAIL_FROM_MESSAGE })
      .regex(MAIL_FROM_PATTERN, { error: MAIL_FROM_MESSAGE }),
    /** AES-256-GCM key of the TOTP secrets at rest (T5.01a). */
    MFA_ENCRYPTION_KEY: z
      .string({ error: MFA_ENCRYPTION_KEY_MESSAGE })
      .regex(AES_256_KEY_PATTERN, { error: MFA_ENCRYPTION_KEY_MESSAGE }),
    MONGO_SYNC_INDEXES_ON_BOOT: z.stringbool().default(true),
    MONGODB_URI: z.string().regex(MONGODB_URI_PATTERN),
    NODE_ENV: z.enum(NODE_ENVS).default("development"),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url({ protocol: HTTP_PROTOCOL }),
    /** Also ships each log line via OTLP (ADR-0034); stdout always gets it. */
    OTEL_LOGS_EXPORTER: z.enum(OTEL_LOGS_EXPORTERS).optional(),
    OTEL_SDK_DISABLED: z.stringbool().default(false),
    OTEL_SERVICE_NAME: z.string().trim().min(1).optional(),
    /** Age at which the Outbox cleanup deletes a delivered event (ADR-0039). */
    OUTBOX_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_OUTBOX_RETENTION_DAYS),
    /** The one production cannot boot without; the others are optional. */
    PAYMENT_DEFAULT_PROVIDER: emptyAsUnset(
      z.enum(["stripe", "asaas"]).default("stripe")
    ),
    PORT: z.coerce.number().int().min(1).max(MAX_PORT).default(DEFAULT_PORT),
    /**
     * Set by the `start:worker` / `dev:worker` scripts, not by `.env`: names
     * the service (`${APP_SLUG}-worker`) before any module is loaded.
     */
    PROCESS_ROLE: z.enum(PROCESS_ROLES).default("api"),
    /** Global limit per user (or IP, without one) of each route (T3.09). */
    RATE_LIMIT_DEFAULT_LIMIT: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_RATE_LIMIT_LIMIT),
    /** Window of the global limit, in milliseconds. */
    RATE_LIMIT_DEFAULT_TTL_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_RATE_LIMIT_TTL_MS),
    /**
     * Requests per minute of an organization while no plan says otherwise
     * (`OrganizationRateLimitPolicy`; billing replaces it in T7.07).
     */
    RATE_LIMIT_ORG_DEFAULT_RPM: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_RATE_LIMIT_ORG_RPM),
    /**
     * Optional namespace before `${APP_SLUG}:` in every Redis key (T3.07):
     * separates environments sharing one Redis and isolates test workers.
     */
    REDIS_KEY_NAMESPACE: z
      .string()
      .regex(REDIS_KEY_NAMESPACE_PATTERN)
      .default(""),
    REDIS_URL: z.url({ protocol: REDIS_PROTOCOL }),
    /** Loads the `WorkersModule` in the API process too (ADR-0039, item 9). */
    RUN_WORKERS_IN_API: z.stringbool().default(false),
    S3_ACCESS_KEY: s3Setting,
    S3_BUCKET: s3Setting,
    /** Of an S3-compatible service; AWS S3 (by region) when unset. */
    S3_ENDPOINT: z.url({ protocol: HTTP_PROTOCOL }).optional(),
    /** `host/bucket/key` instead of `bucket.host/key`; RustFS needs it. */
    S3_FORCE_PATH_STYLE: z.stringbool().default(false),
    /** Base of the permanent URLs, bucket or CDN (ADR-0045); no final `/`. */
    S3_PUBLIC_URL: z
      .url({ error: S3_MESSAGE, protocol: HTTP_PROTOCOL })
      .transform((url) => url.replace(TRAILING_SLASHES, "")),
    S3_REGION: s3Setting,
    S3_SECRET_KEY: s3Setting,
    SMTP_HOST: z
      .string({ error: MAIL_MESSAGE })
      .min(1, { error: MAIL_MESSAGE }),
    /** Goes with `SMTP_USER`; none of them for a server without login. */
    SMTP_PASSWORD: z.string().min(1).optional(),
    SMTP_PORT: z.coerce
      .number({ error: MAIL_MESSAGE })
      .int()
      .min(1, { error: MAIL_MESSAGE })
      .max(MAX_PORT),
    /** TLS from the start (port 465); otherwise STARTTLS when offered. */
    SMTP_SECURE: z.stringbool().default(false),
    SMTP_USER: z.string().min(1).optional(),
    STRIPE_SECRET_KEY: paymentCredential,
    STRIPE_WEBHOOK_SECRET: paymentCredential,
    /** Trust `X-Forwarded-*` (only behind a known proxy / load balancer). */
    TRUST_PROXY: z.stringbool().default(false),
    /** Probes and `/metrics` of the worker process (`main.worker.ts`). */
    WORKER_PORT: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_PORT)
      .default(DEFAULT_WORKER_PORT),
  })
  .superRefine((env, context) => {
    if (!isKeyPair(env.JWT_PRIVATE_KEY, env.JWT_PUBLIC_KEY)) {
      context.addIssue({
        code: "custom",
        message: "Does not match JWT_PRIVATE_KEY",
        path: ["JWT_PUBLIC_KEY"],
      });
    }
    if ((env.SMTP_USER === undefined) !== (env.SMTP_PASSWORD === undefined)) {
      context.addIssue({
        code: "custom",
        message: "SMTP_USER and SMTP_PASSWORD go together",
        path: [env.SMTP_USER === undefined ? "SMTP_USER" : "SMTP_PASSWORD"],
      });
    }
    if (env.NODE_ENV === "production") {
      const provider = env.PAYMENT_DEFAULT_PROVIDER;
      for (const key of PAYMENT_PROVIDER_ENV[provider]) {
        if (env[key] === undefined) {
          context.addIssue({
            code: "custom",
            message: `Required in production while PAYMENT_DEFAULT_PROVIDER is "${provider}"`,
            path: [key],
          });
        }
      }
    }
    const keyIds = [
      env.JWT_KEY_ID,
      ...env.JWT_PREVIOUS_PUBLIC_KEYS.map(({ keyId }) => keyId),
    ];
    if (new Set(keyIds).size !== keyIds.length) {
      context.addIssue({
        code: "custom",
        message: "Repeats a key id, or lists the one in JWT_KEY_ID",
        path: ["JWT_PREVIOUS_PUBLIC_KEYS"],
      });
    }
  })
  .transform(
    ({
      API_DOCS_ENABLED,
      DATABASE_LISTEN_URL,
      LOG_LEVEL,
      OTEL_LOGS_EXPORTER,
      OTEL_SERVICE_NAME,
      ...env
    }) => ({
      ...env,
      API_DOCS_ENABLED: API_DOCS_ENABLED ?? env.NODE_ENV !== "production",
      DATABASE_LISTEN_URL: DATABASE_LISTEN_URL ?? env.DATABASE_URL,
      LOG_LEVEL: LOG_LEVEL ?? DEFAULT_LOG_LEVEL[env.NODE_ENV],
      OTEL_LOGS_EXPORTER:
        OTEL_LOGS_EXPORTER ?? DEFAULT_OTEL_LOGS_EXPORTER[env.NODE_ENV],
      OTEL_SERVICE_NAME:
        OTEL_SERVICE_NAME ?? `${env.APP_SLUG}-${env.PROCESS_ROLE}`,
    })
  );

export type Env = z.infer<typeof envSchema>;
