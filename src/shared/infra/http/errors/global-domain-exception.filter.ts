import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Injectable,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { ErrorMessageTranslator } from "./error-message-translator";
import { setHttpErrorContext } from "./http-error-context";
import {
  buildProblemDetails,
  PROBLEM_JSON_CONTENT_TYPE,
} from "./problem-details";
import { resolveHttpError } from "./resolve-http-error";

@Catch()
@Injectable()
export class GlobalDomainExceptionFilter implements ExceptionFilter {
  constructor(private readonly translator: ErrorMessageTranslator) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();

    const error = resolveHttpError(exception);
    setHttpErrorContext(request, {
      code: error.code,
      exception,
      status: error.status,
    });

    if (reply.sent) {
      return;
    }

    const body = buildProblemDetails({
      code: error.code,
      detail: this.translator.translate(
        { args: error.args, i18nKey: error.i18nKey },
        host
      ),
      ...(error.errors === undefined ? {} : { errors: error.errors }),
      status: error.status,
      url: request.url,
    });

    reply
      .status(error.status)
      .header("content-type", PROBLEM_JSON_CONTENT_TYPE)
      .send(JSON.stringify(body));
  }
}
