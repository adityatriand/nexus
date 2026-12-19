import { describe, expect, it } from "vitest";
import { deltaText, finishReason } from "./deltaText";

describe("deltaText", () => {
  it("returns the delta content from a normal chunk", () => {
    expect(deltaText({ choices: [{ delta: { content: "hi" } }] })).toBe("hi");
  });

  it("returns empty string for an empty choices array", () => {
    expect(deltaText({ choices: [] })).toBe("");
  });

  it("returns empty string when delta is missing", () => {
    expect(deltaText({ choices: [{}] })).toBe("");
  });

  it("returns empty string for a non-object chunk", () => {
    expect(deltaText(null)).toBe("");
    expect(deltaText("not json")).toBe("");
    expect(deltaText(42)).toBe("");
  });
});

describe("finishReason", () => {
  it("returns choices[0].finish_reason when present", () => {
    expect(finishReason({ choices: [{ finish_reason: "stop" }] })).toBe("stop");
  });

  it("returns null when absent", () => {
    expect(finishReason({ choices: [{}] })).toBeNull();
    expect(finishReason(null)).toBeNull();
  });
});
