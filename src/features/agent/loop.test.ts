import { describe, expect, it } from "vitest";
import { callKey, toSendMessages } from "@/features/agent/loop";
import type { ChatMessage } from "@/lib/tauri";

describe("toSendMessages", () => {
  it("drops tool calls that never got a result (Stop mid-turn)", () => {
    const history = [
      { id: "1", role: "user", content: "fix it", created_at: 0 },
      { id: "2", role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "read_file", arguments: "{}" } }, { id: "b", type: "function", function: { name: "read_file", arguments: "{}" } }], created_at: 0 },
      { id: "3", role: "tool", content: "ok", tool_call_id: "a", created_at: 0 },
    ] as unknown as ChatMessage[];
    const out = toSendMessages(history);
    expect(out[1].tool_calls?.map((t) => (t as { id: string }).id)).toEqual(["a"]);
  });

  it("removes an assistant message whose only tool call is unanswered", () => {
    const history = [
      { id: "1", role: "user", content: "hi", created_at: 0 },
      { id: "2", role: "assistant", content: "", tool_calls: [{ id: "x", type: "function", function: { name: "read_file", arguments: "{}" } }], created_at: 0 },
    ] as unknown as ChatMessage[];
    expect(toSendMessages(history)).toHaveLength(1);
  });

  it("drops a tool message that answers no known call (e.g. the UI-only check card)", () => {
    const history = [
      { id: "1", role: "user", content: "fix it", created_at: 0 },
      { id: "2", role: "tool", content: "", tool_call_id: "chk", created_at: 0 },
      { id: "3", role: "user", content: "still broken", created_at: 0 },
    ] as unknown as ChatMessage[];
    const out = toSendMessages(history);
    expect(out.filter((m) => m.role === "user")).toHaveLength(2);
    expect(out.some((m) => m.role === "tool")).toBe(false);
  });
});

describe("callKey", () => {
  it("is the same regardless of argument key order", () => {
    const a = { id: "1", name: "read_file", args: '{"path":"a.ts","start":1}' };
    const b = { id: "2", name: "read_file", args: '{"start":1,"path":"a.ts"}' };
    expect(callKey(a)).toBe(callKey(b));
  });

  it("differs when arguments differ", () => {
    const a = { id: "1", name: "read_file", args: '{"path":"a.ts"}' };
    const b = { id: "2", name: "read_file", args: '{"path":"b.ts"}' };
    expect(callKey(a)).not.toBe(callKey(b));
  });

  it("falls back to the raw args string on invalid JSON", () => {
    const tc = { id: "1", name: "read_file", args: "not json" };
    expect(callKey(tc)).toBe("read_file:not json");
  });
});
