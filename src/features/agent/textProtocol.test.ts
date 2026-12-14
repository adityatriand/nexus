import { describe, expect, it } from "vitest";
import { parseToolBlock, protocolPrompt, toTextHistory } from "@/features/agent/textProtocol";
import type { ToolSchema } from "@/features/agent/tools";

const tools: ToolSchema[] = [
  { type: "function", function: { name: "read_file", description: "Read a file.", parameters: { type: "object", properties: { path: {} } } } },
];

describe("protocolPrompt", () => {
  it("lists the exact instruction and one line per tool", () => {
    const prompt = protocolPrompt(tools);
    expect(prompt).toContain('<tool name="read_file">{"path":"src/a.js"}</tool>');
    expect(prompt).toContain("read_file(path) — Read a file.");
  });
});

describe("parseToolBlock", () => {
  it("parses a plain tool block", () => {
    const result = parseToolBlock('Sure, let me check.\n<tool name="read_file">{"path":"src/a.js"}</tool>');
    expect(result.before).toBe("Sure, let me check.\n");
    expect(result.call).toEqual({ name: "read_file", args: '{"path":"src/a.js"}' });
  });

  it("tolerates whitespace and newlines inside the tag", () => {
    const result = parseToolBlock('<tool name="read_file">\n  {"path":"src/a.js"}\n</tool>');
    expect(result.call).toEqual({ name: "read_file", args: '{"path":"src/a.js"}' });
  });

  it("tolerates a fenced block around the tag", () => {
    const result = parseToolBlock('before\n```\n<tool name="read_file">{"path":"src/a.js"}</tool>\n```');
    expect(result.call).toEqual({ name: "read_file", args: '{"path":"src/a.js"}' });
  });

  it("returns an error for invalid JSON inside the tag", () => {
    const result = parseToolBlock('<tool name="read_file">{not json}</tool>');
    expect(result.call).toBeNull();
    expect(result.error).toMatch(/tool block JSON/);
  });

  it("returns no call when there is no tool tag", () => {
    const result = parseToolBlock("just an answer, no tool");
    expect(result.call).toBeNull();
    expect(result.error).toBeUndefined();
    expect(result.before).toBe("just an answer, no tool");
  });
});

describe("toTextHistory", () => {
  it("turns a user message's images into [image] placeholder text", () => {
    const out = toTextHistory([{ role: "user", content: "what is this?", images: ["data:image/jpeg;base64,a", "data:image/jpeg;base64,b"] }]);
    expect(out).toEqual([{ role: "user", content: "what is this?\n[image] [image]" }]);
  });

  it("renders an assistant tool call as a tag, and the tool result as a user <result>", () => {
    const out = toTextHistory([
      { role: "user", content: "read src/a.js" },
      { role: "assistant", content: "", tool_calls: [{ id: "call_1", name: "read_file", args: '{"path":"src/a.js"}' }] },
      { role: "tool", content: "const x = 1;", tool_call_id: "call_1" },
    ]);
    expect(out).toEqual([
      { role: "user", content: "read src/a.js" },
      { role: "assistant", content: '<tool name="read_file">{"path":"src/a.js"}</tool>' },
      { role: "user", content: '<result name="read_file">const x = 1;</result>' },
    ]);
  });
});
