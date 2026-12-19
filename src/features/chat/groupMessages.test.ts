import { describe, expect, it } from "vitest";
import { groupMessages } from "@/features/chat/MessageList";
import type { ChatMessage } from "@/lib/tauri";

function tool(id: string): ChatMessage {
  return {
    id,
    role: "tool",
    content: "ok",
    created_at: 0,
    tool: { name: "read_file", args: "{}", permission: "read", status: "auto", summary: "auto-allowed (read)" },
  };
}

function hiddenStep(id: string, content = ""): ChatMessage {
  return { id, role: "assistant", content, created_at: 0, tool_calls: [{ id: `${id}-call`, name: "read_file", args: "{}" }] };
}

describe("groupMessages", () => {
  it("keeps tool results from separate model steps in one group", () => {
    const items = groupMessages([
      { id: "u", role: "user", content: "fix it", created_at: 0 },
      hiddenStep("a1"),
      tool("t1"),
      hiddenStep("a2", "\n"),
      tool("t2"),
      tool("t3"),
    ]);
    expect(items.map((item) => item.kind)).toEqual(["single", "group"]);
    expect(items[1].kind === "group" && items[1].messages.map((m) => m.id)).toEqual(["t1", "t2", "t3"]);
  });

  it("does not hide the assistant message that is still streaming", () => {
    const items = groupMessages([hiddenStep("live")], "live");
    expect(items).toEqual([{ kind: "single", message: hiddenStep("live") }]);
  });

  it("keeps a fallback note visible between tool groups", () => {
    const note: ChatMessage = {
      id: "sw",
      role: "assistant",
      content: "",
      created_at: 0,
      switches: [{ from: "Gemini", reason: "rate limited", to: "Z.ai" }],
    };
    const items = groupMessages([tool("t1"), tool("t2"), note, tool("t3")]);
    expect(items.map((item) => item.kind)).toEqual(["group", "single", "single"]);
  });
});
