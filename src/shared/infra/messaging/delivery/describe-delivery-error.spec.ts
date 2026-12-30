import { describe, expect, it } from "vitest";
import { ResourceNotFoundError } from "@/shared/core/errors/common-errors";
import {
  describeDeliveryError,
  MAX_LAST_ERROR_LENGTH,
} from "./describe-delivery-error";

const PERSONAL_DATA = "jane@example.test";

describe("describeDeliveryError", () => {
  it("keeps only the code of a DomainError", () => {
    expect(
      describeDeliveryError(new ResourceNotFoundError("user", PERSONAL_DATA))
    ).toBe("COMMON.RESOURCE_NOT_FOUND");
  });

  it("keeps names and codes of the cause chain, never the messages", () => {
    const cause = Object.assign(new TypeError(PERSONAL_DATA), {
      code: "P2002",
    });

    expect(describeDeliveryError(new Error(PERSONAL_DATA, { cause }))).toBe(
      "Error <- TypeError [P2002]"
    );
  });

  it("drops a code that is not an identifier", () => {
    const error = Object.assign(new Error("boom"), { code: PERSONAL_DATA });

    expect(describeDeliveryError(error)).toBe("Error");
  });

  it("describes a thrown value by its type only", () => {
    expect(describeDeliveryError(PERSONAL_DATA)).toBe(
      "Non-error value (string)"
    );
  });

  it("stops on a circular cause chain", () => {
    const error = new Error("boom");
    error.cause = error;

    expect(describeDeliveryError(error).split(" <- ")).toHaveLength(6);
  });

  it("truncates the text", () => {
    const error = new Error("boom");
    error.name = "E".repeat(MAX_LAST_ERROR_LENGTH * 2);

    expect(describeDeliveryError(error)).toHaveLength(MAX_LAST_ERROR_LENGTH);
  });
});
