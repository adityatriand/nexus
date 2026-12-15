import { describe, expect, it } from "vitest";
import { toWireMessages } from "@/features/chat/send";

const history = [
  { role: "assistant" as const, content: "", tool_calls: [{ id: "a", name: "read_file", args: "{}" }, { id: "b", name: "read_file", args: "{}", signature: "REAL" }] },
];

describe("toWireMessages for Gemini", () => {
  it("adds the placeholder signature only for Gemini and keeps real ones", () => {
    const g = toWireMessages(history, { gemini: true })[0].tool_calls!;
    expect(g[0].extra_content?.google.thought_signature).toBe("skip_thought_signature_validator");
    expect(g[1].extra_content?.google.thought_signature).toBe("REAL");
    expect(toWireMessages(history)[0].tool_calls![0].extra_content).toBeUndefined();
  });
});
