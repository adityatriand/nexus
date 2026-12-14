import { describe, expect, it } from "vitest";
import { expandCommand, parseSlash } from "@/features/skills/slash";

describe("parseSlash", () => {
  it("parses a name with args", () => {
    expect(parseSlash("/fix-lint src/a.ts")).toEqual({ name: "fix-lint", args: "src/a.ts" });
  });

  it("parses a bare name with no args", () => {
    expect(parseSlash("/pr")).toEqual({ name: "pr", args: "" });
  });

  it("returns null for text that does not start with a slash", () => {
    expect(parseSlash("hello /world")).toBeNull();
  });
});

describe("expandCommand", () => {
  it("replaces every $ARGUMENTS placeholder", () => {
    expect(expandCommand("do $ARGUMENTS now, again $ARGUMENTS", "X")).toBe("do X now, again X");
  });

  it("appends an Arguments line when there is no placeholder and args were given", () => {
    expect(expandCommand("do the thing", "X")).toBe("do the thing\n\nArguments: X");
  });

  it("leaves the body alone when there is no placeholder and no args", () => {
    expect(expandCommand("do the thing", "")).toBe("do the thing");
  });
});
