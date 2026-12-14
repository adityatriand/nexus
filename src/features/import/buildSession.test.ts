import { describe, expect, it } from "vitest";
import { buildSession } from "@/features/import/buildSession";
import type { ChatMeta, ImportedMessage } from "@/lib/tauri";

const meta: ChatMeta = { id: "c1", source: "claude", title: "Fix the login bug", project_path: "/repo", updated_at: Date.now(), messages: 2 };
const messages: ImportedMessage[] = [
  { role: "user", text: "why does login fail" },
  { role: "assistant", text: "because of a stale token" },
];

describe("buildSession", () => {
  it("builds a Claude Code continuation with a note + the imported messages", () => {
    const session = buildSession({ kind: "claude", meta, messages }, "/repo");
    expect(session.title).toBe("↪ Fix the login bug");
    expect(session.project_root).toBe("/repo");
    expect(session.messages).toHaveLength(3);
    expect(session.messages[0].content).toBe("> Continued from Claude Code: Fix the login bug · 2 messages");
    expect(session.messages[1]).toMatchObject({ role: "user", content: "why does login fail" });
    expect(session.messages[2]).toMatchObject({ role: "assistant", content: "because of a stale token" });
  });

  it("builds a Cursor continuation", () => {
    const session = buildSession({ kind: "cursor", meta: { ...meta, source: "cursor" }, messages }, null);
    expect(session.messages[0].content).toContain("Continued from Cursor");
  });

  it("keeps going as a plain chat and notes the failure when the project can't be opened", () => {
    const session = buildSession({ kind: "claude", meta, messages }, "/repo", "not found");
    expect(session.project_root).toBeNull();
    expect(session.messages.at(-1)?.content).toBe("> Could not open project: not found");
  });

  it("builds a pasted conversation as a single user message", () => {
    const session = buildSession({ kind: "paste", text: "old chat text" }, null);
    expect(session.title).toBe("↪ Pasted conversation");
    expect(session.messages).toHaveLength(2);
    expect(session.messages[0].content).toBe("> Continued from a pasted conversation");
    expect(session.messages[1].display).toBe("Pasted conversation (13 chars)");
    expect(session.messages[1].content).toContain("<conversation>\nold chat text\n</conversation>");
  });
});
