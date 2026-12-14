import { describe, expect, it } from "vitest";
import { compact, estimateTokens, stripOldImages } from "@/features/agent/compact";
import type { SendMessage } from "@/features/chat/send";

describe("estimateTokens", () => {
  it("is ceil(total chars / 4)", () => {
    expect(estimateTokens([{ content: "12345678" }])).toBe(2);
    expect(estimateTokens([{ content: "123" }])).toBe(1);
  });

  it("adds the JSON size of the tools", () => {
    const withoutTools = estimateTokens([{ content: "" }]);
    const withTools = estimateTokens([{ content: "" }], [{ a: 1 }]);
    expect(withTools).toBeGreaterThan(withoutTools);
  });

  it("counts each image as 1,000 tokens", () => {
    const withoutImage = estimateTokens([{ content: "" }]);
    const withOneImage = estimateTokens([{ content: "", images: ["data:image/jpeg;base64,x"] }]);
    expect(withOneImage - withoutImage).toBe(1000);
  });
});

describe("compact", () => {
  it("returns the messages unchanged when under budget", () => {
    const messages: SendMessage[] = [{ role: "system", content: "sys" }, { role: "user", content: "hi" }];
    expect(compact(messages, 1000)).toBe(messages);
  });

  it("blanks tool results older than the last 6 messages before dropping anything", () => {
    const messages: SendMessage[] = [
      { role: "system", content: "sys" },
      { role: "tool", content: "x".repeat(2000), tool_call_id: "c1" }, // outside the last 6 messages
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
      { role: "assistant", content: "d" },
      { role: "user", content: "e" },
      { role: "assistant", content: "f" },
      { role: "user", content: "g" },
    ];
    const out = compact(messages, 20);
    expect(out[1].content).toBe("[earlier tool output removed]");
    expect(out).toHaveLength(messages.length);
  });

  it("drops the oldest non-system messages and inserts one note, keeping the latest user message", () => {
    const messages: SendMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "old-1" },
      { role: "assistant", content: "old-2" },
      { role: "user", content: "latest question".repeat(50) },
    ];
    const out = compact(messages, 10);
    expect(out[0]).toEqual(messages[0]);
    expect(out[1].content).toMatch(/earlier messages omitted to fit the model's context/);
    expect(out.at(-1)).toEqual(messages.at(-1));
  });

  it("keeps images only on the last user message that has them, turning older ones into [image] text", () => {
    const messages: SendMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "first", images: ["data:image/jpeg;base64,a"] },
      { role: "assistant", content: "b".repeat(3000) }, // forces compaction past the tool-blanking step
      { role: "user", content: "latest", images: ["data:image/jpeg;base64,b"] },
    ];
    const out = compact(messages, 2000);
    const first = out.find((m) => m.content.startsWith("first"))!;
    expect(first.images).toBeUndefined();
    expect(first.content).toBe("first\n[image]");
    const last = out.find((m) => m.content === "latest")!;
    expect(last.images).toEqual(["data:image/jpeg;base64,b"]);
  });

  it("never splits an assistant tool_calls message from its tool results", () => {
    const messages: SendMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "a".repeat(3000) }, // dropping this alone is enough to fit the budget
      { role: "assistant", content: "b", tool_calls: [{ id: "c1", name: "read_file", args: "{}" }] },
      { role: "tool", content: "ok", tool_call_id: "c1" },
      { role: "user", content: "latest" },
    ];
    const out = compact(messages, 50);
    const assistantIdx = out.findIndex((m) => m.role === "assistant");
    expect(assistantIdx).toBeGreaterThan(-1);
    expect(out[assistantIdx + 1]?.role).toBe("tool");
    expect(out.at(-1)).toEqual(messages.at(-1));
  });
});

describe("stripOldImages", () => {
  it("keeps images only on the latest user message", () => {
    const out = stripOldImages([
      { role: "user", content: "look", images: ["data:a"] },
      { role: "assistant", content: "ok" },
      { role: "user", content: "and now text only" },
    ] as never);
    expect(out[0].images).toBeUndefined();
    expect(out[0].content).toContain("[image]");
    expect(out.some((m: { images?: string[] }) => m.images?.length)).toBe(false);
  });
});
