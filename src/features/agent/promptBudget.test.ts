import { describe, expect, it } from "vitest";
import { AGENT_RULES } from "@/features/agent/loop";
import { estimateTokens } from "@/features/agent/compact";
import { protocolPrompt } from "@/features/agent/textProtocol";
import { TOOLS } from "@/features/agent/tools";

describe("prompt budget (4.5)", () => {
  it("keeps the native system prompt + tools JSON within 1,500 tokens", () => {
    expect(estimateTokens([{ content: AGENT_RULES }], TOOLS)).toBeLessThanOrEqual(1500);
  });

  it("keeps the text-mode system prompt + protocol instructions within 1,500 tokens", () => {
    const content = `${AGENT_RULES}\n\n${protocolPrompt(TOOLS)}`;
    expect(estimateTokens([{ content }])).toBeLessThanOrEqual(1500);
  });
});
