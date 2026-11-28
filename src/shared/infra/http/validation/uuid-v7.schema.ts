import { z } from "zod";

/**
 * UUIDv7 (RFC 9562) at the HTTP boundary, for params and body (ADR-0014).
 * Any other version or a malformed value fails the DTO with `400`
 * `COMMON.VALIDATION_FAILED` (ADR-0029); the domain still rehydrates it with
 * `UniqueEntityID.parse`.
 */
export const uuidV7Schema = z
  .uuid({ version: "v7" })
  .describe("UUIDv7 identifier (RFC 9562)");

/** `:id` route param, e.g. `@Param() { id }: IdParamDto`. */
export const idParamSchema = z.object({ id: uuidV7Schema });
