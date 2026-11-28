import { describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { idParamSchema, uuidV7Schema } from "./uuid-v7.schema";

const UUID_V4 = "9b2f4c1e-8d3a-4f6b-9c7e-2a1b3c4d5e6f";

describe("uuidV7Schema", () => {
  it("accepts a UUIDv7 created by the domain", () => {
    const id = UniqueEntityID.create().toString();

    expect(uuidV7Schema.safeParse(id)).toEqual({ data: id, success: true });
  });

  it.each([
    ["a UUIDv4", UUID_V4],
    ["a malformed value", "not-a-uuid"],
    ["an empty string", ""],
  ])("rejects %s", (_label, value) => {
    expect(uuidV7Schema.safeParse(value).success).toBe(false);
  });

  it("agrees with UniqueEntityID.parse on the version", () => {
    expect(UniqueEntityID.parse(UUID_V4).isLeft()).toBe(true);
    expect(uuidV7Schema.safeParse(UUID_V4).success).toBe(false);
  });
});

describe("idParamSchema", () => {
  it("points the issue at the id param", () => {
    const result = idParamSchema.safeParse({ id: UUID_V4 });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([["id"]]);
  });
});
