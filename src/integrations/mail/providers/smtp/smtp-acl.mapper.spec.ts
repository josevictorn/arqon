import { describe, expect, it } from "vitest";
import { MailAuthenticationError } from "@/integrations/mail/contracts/mail.gateway";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";
import { SmtpAclMapper } from "./smtp-acl.mapper";

const ADDRESS = "ana@acme.test";

/** As `nodemailer` builds it: the address is all over the error. */
const smtpError = (fields: Record<string, unknown>): Error =>
  Object.assign(new Error(`Failed for <${ADDRESS}>`), {
    recipient: ADDRESS,
    response: `<${ADDRESS}> failed`,
    ...fields,
  });

describe("SmtpAclMapper", () => {
  it.each([
    ["a refused recipient", { code: "EENVELOPE", responseCode: 550 }],
    ["a refused message", { code: "EMESSAGE", responseCode: 554 }],
    ["an invalid address", { code: "EENVELOPE" }],
  ])("takes %s as a rejection", (_, fields) => {
    expect(SmtpAclMapper.isRejection(smtpError(fields))).toBe(true);
  });

  it.each([
    ["server_error", { code: "EENVELOPE", responseCode: 450 }],
    ["server_error", { code: "EAUTH", responseCode: 454 }],
    ["timeout", { code: "ETIMEDOUT" }],
    ["network", { code: "ESOCKET", originalCode: "ECONNREFUSED" }],
    ["network", { code: "ECONNECTION" }],
    ["network", { code: "EDNS" }],
    ["network", { code: "ETLS", responseCode: 502 }],
  ])("maps to a transient %s: %o", (failure, fields) => {
    const error = smtpError(fields);

    expect(SmtpAclMapper.isRejection(error)).toBe(false);
    const exception = SmtpAclMapper.toException(error);
    expect(exception).toBeInstanceOf(TransientIntegrationError);
    expect(exception).toMatchObject({ failure });
  });

  it.each([
    { code: "EAUTH", responseCode: 535 },
    { code: "EAUTH" },
    { code: "EENVELOPE", responseCode: 530 },
  ])("keeps refused credentials apart from a rejection: %o", (fields) => {
    const error = smtpError(fields);

    expect(SmtpAclMapper.isRejection(error)).toBe(false);
    expect(SmtpAclMapper.toException(error)).toBeInstanceOf(
      MailAuthenticationError
    );
  });

  it("keeps an abort as is: it is not a failure of the server", () => {
    const abort = Object.assign(new Error("aborted"), {
      code: "EABORT",
      name: "AbortError",
    });

    expect(SmtpAclMapper.isRejection(abort)).toBe(false);
    expect(SmtpAclMapper.toException(abort)).toBe(abort);
  });

  it.each([
    { code: "ESOCKET", originalCode: "ECONNRESET" },
    { code: "EENVELOPE", responseCode: 450 },
    { code: "EAUTH", responseCode: 535 },
    { code: "ESTREAM" },
    {},
  ])("never carries the original error: %o", (fields) => {
    const exception = SmtpAclMapper.toException(smtpError(fields)) as Error;

    expect(exception.cause).toBeUndefined();
    expect(`${exception.stack}${JSON.stringify(exception)}`).not.toContain(
      ADDRESS
    );
  });

  it.each(["text", null, undefined])("survives a thrown %s", (thrown) => {
    expect(SmtpAclMapper.isRejection(thrown)).toBe(false);
    expect(SmtpAclMapper.toException(thrown)).toMatchObject({
      message: "The e-mail could not be sent (unknown reason).",
    });
  });
});
