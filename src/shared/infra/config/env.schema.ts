import { z } from "zod";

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
const MAX_PORT = 65_535;
const DEFAULT_LOG_SLOW_THRESHOLD_MS = 500;
const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 1000;
const DEFAULT_RATE_LIMIT_LIMIT = 100;
const DEFAULT_RATE_LIMIT_TTL_MS = 60_000;
const DEFAULT_RATE_LIMIT_ORG_RPM = 600;
const DEFAULT_KAFKA_TOPIC_PARTITIONS = 3;

/** Kebab-case project slug (ADR-0012), e.g. `acme-cloud`. */
const SLUG_PATTERN = /^[a-z][a-z0-9-]*$/u;
const HTTP_PROTOCOL = /^https?$/u;
const POSTGRES_PROTOCOL = /^postgres(?:ql)?$/u;
const REDIS_PROTOCOL = /^rediss?$/u;
/** Zero or more `segment:` groups, e.g. `staging:` or `test:3:0f9c…:`. */
const REDIS_KEY_NAMESPACE_PATTERN = /^(?:[a-z0-9_-]+:)*$/u;
/** `host:port` of one Kafka bootstrap broker, e.g. `localhost:9092`. */
const KAFKA_BROKER_PATTERN = /^[A-Za-z0-9.-]+:\d{1,5}$/u;
/** Characters Kafka accepts in a topic name (T4.01a), e.g. `test.3.0f9c….`. */
const KAFKA_TOPIC_PREFIX_PATTERN = /^[A-Za-z0-9._-]*$/u;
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

export const envSchema = z
  .object({
    API_DOCS_ENABLED: z.stringbool().optional(),
    APP_NAME: z.string().trim().min(1),
    APP_SLUG: z.string().regex(SLUG_PATTERN),
    CORS_ORIGINS: commaSeparated(z.url({ protocol: HTTP_PROTOCOL })),
    DATABASE_URL: z.url({ protocol: POSTGRES_PROTOCOL }),
    /** Timeout of each `/health/ready` check (T3.08c); a slower one is `down`. */
    HEALTH_CHECK_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_HEALTH_CHECK_TIMEOUT_MS),
    /** Bootstrap brokers of any Kafka API compatible cluster (ADR-0021). */
    KAFKA_BROKERS: commaSeparated(z.string().regex(KAFKA_BROKER_PATTERN)).pipe(
      z.array(z.string()).min(1)
    ),
    /** Defaults to `APP_SLUG` (ADR-0012). */
    KAFKA_CLIENT_ID: z.string().trim().min(1).optional(),
    /**
     * Creates the missing topics (and their `.dlq`) on boot (T4.01a, called by
     * T4.02). Disable only where topics are managed out of band.
     */
    KAFKA_ENSURE_TOPICS_ON_BOOT: z.stringbool().default(true),
    /** Partitions of each topic `KafkaTopicAdmin.ensureTopics` creates. */
    KAFKA_TOPIC_PARTITIONS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_KAFKA_TOPIC_PARTITIONS),
    /**
     * Prefix of every physical topic name (`KafkaTopicNaming`): separates
     * environments sharing one cluster and isolates test files.
     */
    KAFKA_TOPIC_PREFIX: z
      .string()
      .regex(KAFKA_TOPIC_PREFIX_PATTERN)
      .default(""),
    /** Replication factor of each topic `ensureTopics` creates. */
    KAFKA_TOPIC_REPLICATION_FACTOR: z.coerce
      .number()
      .int()
      .positive()
      .default(1),
    LOG_LEVEL: z.enum(LOG_LEVELS).optional(),
    LOG_READ_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(1),
    LOG_SLOW_THRESHOLD_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_LOG_SLOW_THRESHOLD_MS),
    MONGO_SYNC_INDEXES_ON_BOOT: z.stringbool().default(true),
    MONGODB_URI: z.string().regex(MONGODB_URI_PATTERN),
    NODE_ENV: z.enum(NODE_ENVS).default("development"),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url({ protocol: HTTP_PROTOCOL }),
    /** Also ships each log line via OTLP (ADR-0034); stdout always gets it. */
    OTEL_LOGS_EXPORTER: z.enum(OTEL_LOGS_EXPORTERS).optional(),
    OTEL_SDK_DISABLED: z.stringbool().default(false),
    OTEL_SERVICE_NAME: z.string().trim().min(1).optional(),
    PORT: z.coerce.number().int().min(1).max(MAX_PORT).default(DEFAULT_PORT),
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
    /** Trust `X-Forwarded-*` (only behind a known proxy / load balancer). */
    TRUST_PROXY: z.stringbool().default(false),
  })
  .transform(
    ({
      API_DOCS_ENABLED,
      KAFKA_CLIENT_ID,
      LOG_LEVEL,
      OTEL_LOGS_EXPORTER,
      OTEL_SERVICE_NAME,
      ...env
    }) => ({
      ...env,
      API_DOCS_ENABLED: API_DOCS_ENABLED ?? env.NODE_ENV !== "production",
      KAFKA_CLIENT_ID: KAFKA_CLIENT_ID ?? env.APP_SLUG,
      LOG_LEVEL: LOG_LEVEL ?? DEFAULT_LOG_LEVEL[env.NODE_ENV],
      OTEL_LOGS_EXPORTER:
        OTEL_LOGS_EXPORTER ?? DEFAULT_OTEL_LOGS_EXPORTER[env.NODE_ENV],
      OTEL_SERVICE_NAME: OTEL_SERVICE_NAME ?? `${env.APP_SLUG}-api`,
    })
  );

export type Env = z.infer<typeof envSchema>;
