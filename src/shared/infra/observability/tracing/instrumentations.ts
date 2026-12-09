import { FastifyOtelInstrumentation } from "@fastify/otel";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { MongoDBInstrumentation } from "@opentelemetry/instrumentation-mongodb";
import { NestInstrumentation } from "@opentelemetry/instrumentation-nestjs-core";
import { PrismaInstrumentation } from "@prisma/instrumentation";

/**
 * The instrumentations of the app (T3.08b, ADR-0006), one list for the
 * production SDK (`startTracing`) and the e2e test SDK. Each one by name,
 * never `auto-instrumentations-node`, to keep boot time and weight in check.
 *
 * - `http`: the root `SERVER` span of each request (W3C `traceparent` in).
 * - `@fastify/otel` (successor of the contrib Fastify instrumentation): the
 *   `request` and handler spans, and the route template on the root span.
 *   Fastify hooks get no span of their own (`instrumentHooks: false`): they
 *   are platform plumbing (Helmet, CORS, context, canonical log), and Nest's
 *   pipeline is already covered by the `nestjs-core` spans.
 * - `nestjs-core`, Prisma (no preview feature since Prisma 6), MongoDB and
 *   ioredis: the work done inside the request. MongoDB and ioredis keep their
 *   defaults: no query values (`enhancedDatabaseReporting` off) and Redis
 *   arguments masked by the default statement serializer.
 */
export const createInstrumentations = () => [
  new HttpInstrumentation(),
  new FastifyOtelInstrumentation({
    instrumentHooks: false,
    registerOnInitialization: true,
  }),
  new NestInstrumentation(),
  new PrismaInstrumentation(),
  new MongoDBInstrumentation(),
  new IORedisInstrumentation(),
];
