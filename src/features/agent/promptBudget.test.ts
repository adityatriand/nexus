import { describe, expect, it } from "vitest";
import { AGENT_RULES, contextFoldersPromptBlock, skillsPromptBlock } from "@/features/agent/loop";
import { estimateTokens } from "@/features/agent/compact";
import { protocolPrompt } from "@/features/agent/textProtocol";
import { TOOLS } from "@/features/agent/tools";
import type { ContextFolder, SkillMeta } from "@/lib/tauri";

describe("prompt budget (4.5)", () => {
  it("keeps the native system prompt + tools JSON within 1,500 tokens", () => {
    expect(estimateTokens([{ content: AGENT_RULES }], TOOLS)).toBeLessThanOrEqual(1500);
  });

  it("keeps the text-mode system prompt + protocol instructions within 1,500 tokens", () => {
    const content = `${AGENT_RULES}\n\n${protocolPrompt(TOOLS)}`;
    expect(estimateTokens([{ content }])).toBeLessThanOrEqual(1500);
  });
});

describe("prompt budget (5.3 skills block)", () => {
  it("keeps 40 skills at 100-char descriptions within ~1,800 extra tokens", () => {
    const skills: SkillMeta[] = Array.from({ length: 40 }, (_, i) => ({
      id: `s${i}`,
      kind: "skill",
      name: `skill-${i}`,
      description: "x".repeat(150),
      argument_hint: null,
      source: "nexus",
      applied: false,
      enabled: true,
    }));
    expect(estimateTokens([{ content: skillsPromptBlock(skills) }])).toBeLessThanOrEqual(1800);
  });
});

describe("prompt budget (context folders)", () => {
  it("caps 5 folders with large trees/readmes at 5,000 chars", () => {
    const folders: ContextFolder[] = Array.from({ length: 5 }, (_, i) => ({
      path: `/repo/others/docs/grill-me/project-${i}/uat`,
      tree: "file.md\n".repeat(500),
      readme: "y".repeat(3000),
    }));
    expect(contextFoldersPromptBlock(folders).length).toBeLessThanOrEqual(5_020);
  });
});

describe("skills block", () => {
  it("offers on-demand built-ins like ui-design but not the ones already applied", () => {
    const base = { kind: "skill" as const, argument_hint: null, source: "builtin" as const };
    const block = skillsPromptBlock([
      { ...base, id: "a", name: "small-edits", description: "d", applied: true, enabled: true },
      { ...base, id: "b", name: "ui-design", description: "d", applied: false, enabled: true },
      { ...base, id: "c", name: "turned-off", description: "d", applied: false, enabled: false },
    ]);
    expect(block).toContain("ui-design");
    expect(block).not.toContain("small-edits");
    expect(block).not.toContain("turned-off");
  });
});
