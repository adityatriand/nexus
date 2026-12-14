import { describe, expect, it } from "vitest";
import { toSendMessages } from "@/features/agent/loop";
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
});
