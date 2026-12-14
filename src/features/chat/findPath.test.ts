import { describe, expect, it } from "vitest";
import { findPath } from "@/features/chat/findPath";

describe("findPath", () => {
  it("finds an absolute path typed among other words", () => {
    expect(findPath("explore about this backend/hrms-api /Users/sociolla/Documents/project/backend/hrms-api")).toBe(
      "/Users/sociolla/Documents/project/backend/hrms-api",
    );
  });

  it("strips trailing punctuation", () => {
    expect(findPath("open /Users/a/b.")).toBe("/Users/a/b");
  });

  it("ignores a tilde path (no ~ expansion in the webview)", () => {
    expect(findPath("open ~/Documents/project")).toBeNull();
  });

  it("ignores a URL, since it is not an absolute path token", () => {
    expect(findPath("see https://example.com/docs for more")).toBeNull();
  });

  it("returns null when there is no absolute path", () => {
    expect(findPath("just a normal message")).toBeNull();
  });
});
