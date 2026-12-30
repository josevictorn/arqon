import { describe, expect, it } from "vitest";
import { parseRedriveArgs } from "./parse-redrive-args";

const ID = "0197a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

describe("parseRedriveArgs", () => {
  it.each([
    [["--id", ID], { action: "redrive", filter: { by: "id", id: ID } }],
    [
      ["--consumer", "testing.a"],
      { action: "redrive", filter: { by: "consumer", consumer: "testing.a" } },
    ],
    [["--all"], { action: "count", filter: { by: "all" } }],
    [["--all", "--yes"], { action: "redrive", filter: { by: "all" } }],
    [["--help"], { action: "help" }],
  ])("accepts %j", (args, expected) => {
    const result = parseRedriveArgs(args);

    expect(result.isRight()).toBe(true);
    expect(result.value).toEqual(expected);
  });

  it.each([
    [[]],
    [["--yes"]],
    [["--all", "--consumer", "testing.a"]],
    [["--id", ID, "--all"]],
    [["--id", "42"]],
    [["--id"]],
    [["--consumer", " "]],
    [["--unknown"]],
    [[ID]],
  ])("rejects %j", (args) => {
    expect(parseRedriveArgs(args).isLeft()).toBe(true);
  });
});
