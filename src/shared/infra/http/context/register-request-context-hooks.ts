import type { FastifyInstance, FastifyRequest } from "fastify";
import type { RequestContext } from "@/shared/application/context/request-context.port";
import type {
  AlsRequestContext,
  RequestContextHandle,
} from "@/shared/infra/context/als-request-context";
import { CORRELATION_ID_HEADER, resolveCorrelationId } from "./correlation-id";

const handles = new WeakMap<object, RequestContextHandle>();

/**
 * Live context of `request`, for hooks that run outside its async path
 * (`onResponse`). `undefined` when the request never got a context.
 */
export const getRequestContextHandle = (
  request: object
): RequestContextHandle | undefined => handles.get(request);

const initialContextOf = (
  request: FastifyRequest,
  correlationId: string
): RequestContext => ({
  actor: {
    actorId: null,
    actorType: "ANONYMOUS",
    // `request.ip` already honours TRUST_PROXY; never parse x-forwarded-for.
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"] ?? null,
  },
  correlationId,
  // Resolved per request by the guards of T5.06 (ADR-0016), never here.
  tenantId: null,
});

/**
 * Opens a `RequestContext` for every request (404 included) in the first
 * Fastify hook, so routing, body parsing, guards, pipes, the controller and
 * the exception filter all run inside it (Nest runs its whole pipeline inside
 * the Fastify handler).
 *
 * A Fastify hook instead of a Nest middleware: it runs for every request,
 * unknown routes included, without depending on `middie`. Fastify 5 re-enters
 * the request's async context after reading the body (`AsyncResource` in its
 * content-type parser), which the socket test of this hook guards.
 * Callback hook on purpose: an async hook resumes Fastify from a promise
 * created outside `run`.
 */
export const registerRequestContextHooks = (
  fastify: FastifyInstance,
  context: AlsRequestContext
): void => {
  fastify.addHook("onRequest", (request, reply, done) => {
    const correlationId = resolveCorrelationId(
      request.headers[CORRELATION_ID_HEADER]
    );
    reply.header(CORRELATION_ID_HEADER, correlationId);
    context.run(initialContextOf(request, correlationId), () => {
      handles.set(request, context.handle());
      done();
    });
  });
};
