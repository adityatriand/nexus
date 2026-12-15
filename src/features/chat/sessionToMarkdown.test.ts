import { describe, expect, it } from "vitest";
import { sessionToMarkdown } from "@/features/chat/sessionToMarkdown";
import type { Session } from "@/lib/tauri";

function session(overrides: Partial<Session>): Session {
  return {
    id: "s1",
    title: "Fix the login bug",
    created_at: 0,
    updated_at: 0,
    pinned_provider: null,
    project_root: null,
    messages: [],
    ...overrides,
  };
}

describe("sessionToMarkdown", () => {
  it("renders user and assistant turns with a title heading", () => {
    const md = sessionToMarkdown(
      session({
        messages: [
          { id: "1", role: "user", content: "hi", created_at: 0 },
          { id: "2", role: "assistant", content: "hello", provider: "openai", model: "gpt-4o", created_at: 0 },
        ],
      }),
    );
    expect(md).toContain("# Fix the login bug");
    expect(md).toContain("**You:**\nhi");
    expect(md).toContain("**Nexus (openai / gpt-4o):**\nhello");
  });

  it("renders a tool card as a one-line quote", () => {
    const md = sessionToMarkdown(
      session({
        messages: [
          {
            id: "1",
            role: "tool",
            content: "",
            created_at: 0,
            tool: { name: "edit_file", args: "{}", permission: "edit", status: "applied", summary: "src/a.ts +1 −0" },
          },
        ],
      }),
    );
    expect(md).toContain("> edit_file — src/a.ts +1 −0");
  });

  it("falls back to a default title", () => {
    expect(sessionToMarkdown(session({ title: "" }))).toContain("# New session");
  });
});
