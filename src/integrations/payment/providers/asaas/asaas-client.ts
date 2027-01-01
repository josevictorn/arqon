import type { z } from "zod";
import { PaymentConfigurationError } from "@/integrations/payment/contracts/payment.errors";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";
import { asaasErrorSchema } from "./asaas-api.schemas";

const UNAUTHORIZED = 401;
const FORBIDDEN = 403;

export interface AsaasClientOptions {
  readonly apiKey: string;
  readonly baseUrl: string;
  /** Of the attempt: one client per call, as its signal. */
  readonly signal: AbortSignal | undefined;
  /** Asaas requires the header from accounts created since 2024-06-13. */
  readonly userAgent: string;
}

/** Asaas refused the request for good. Never has its text, only the codes. */
export class AsaasRejectionError extends Error {
  readonly codes: readonly string[];
  readonly status: number;

  constructor(status: number, codes: readonly string[]) {
    super(`Asaas refused the request (HTTP ${status}).`);
    this.name = "AsaasRejectionError";
    this.codes = codes;
    this.status = status;
  }
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    // `undefined`: the caller checks it against a schema.
  }
};

const toFailure = (response: Response, text: string): Error => {
  const { status } = response;
  if (TransientIntegrationError.isTransientStatus(status)) {
    return TransientIntegrationError.fromHttpStatus(status);
  }
  if (status === FORBIDDEN && response.headers.has("retry-after")) {
    // Only a temporary block for too many requests has this header.
    return new TransientIntegrationError(
      "rate_limited",
      "Asaas blocked the requests for a while.",
      { upstreamStatus: status }
    );
  }
  if (status === UNAUTHORIZED || status === FORBIDDEN) {
    return new PaymentConfigurationError(
      `Asaas refused the credentials (HTTP ${status}).`
    );
  }
  const { data } = asaasErrorSchema.safeParse(parseJson(text));
  return new AsaasRejectionError(
    status,
    data?.errors.map(({ code }) => code) ?? []
  );
};

/** HTTP of the Asaas API: one request, its failure classified, no retry. */
export class AsaasClient {
  constructor(private readonly options: AsaasClientOptions) {}

  async request<T>(
    method: "DELETE" | "GET" | "POST" | "PUT",
    path: string,
    schema: z.ZodType<T>,
    body?: object
  ): Promise<T> {
    const { response, text } = await this.send(method, path, body);
    if (!response.ok) {
      throw toFailure(response, text);
    }
    const result = schema.safeParse(parseJson(text));
    if (!result.success) {
      const fields = result.error.issues.map(({ path: at }) => at.join("."));
      throw new Error(
        `Asaas gave an unexpected answer to ${method} (fields: ${fields.join(", ")}).`
      );
    }
    return result.data;
  }

  private async send(method: string, path: string, body: object | undefined) {
    const { apiKey, baseUrl, signal, userAgent } = this.options;
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        headers: {
          access_token: apiKey,
          "content-type": "application/json",
          "user-agent": userAgent,
        },
        method,
        // `fetch` would send `access_token` to the other host.
        redirect: "error",
        // Asaas answers 403 to a GET with a body.
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(signal === undefined ? {} : { signal }),
      });
      return { response, text: await response.text() };
    } catch (error) {
      signal?.throwIfAborted();
      throw TransientIntegrationError.network(error);
    }
  }
}
