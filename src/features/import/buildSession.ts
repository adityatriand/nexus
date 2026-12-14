// Pure session-building for "Continue a chat" (Claude Code / Cursor / paste) — no I/O, testable in isolation.
import type { ChatMessage, ChatMeta, ImportedMessage, Session } from "@/lib/tauri";

export type ImportSource = { kind: "claude" | "cursor"; meta: ChatMeta; messages: ImportedMessage[] } | { kind: "paste"; text: string };

const SOURCE_LABEL: Record<"claude" | "cursor", string> = { claude: "Claude Code", cursor: "Cursor" };

function noteFor(source: ImportSource): string {
  if (source.kind === "paste") return "> Continued from a pasted conversation";
  return `> Continued from ${SOURCE_LABEL[source.kind]}: ${source.meta.title} · ${source.messages.length} messages`;
}

function titleFor(source: ImportSource): string {
  return source.kind === "paste" ? "↪ Pasted conversation" : `↪ ${source.meta.title}`;
}

function bodyMessages(source: ImportSource, now: number): ChatMessage[] {
  if (source.kind === "paste") {
    const content = `Here is an earlier conversation from another tool. Continue from where it left off.\n\n<conversation>\n${source.text}\n</conversation>`;
    return [{ id: crypto.randomUUID(), role: "user", content, display: `Pasted conversation (${source.text.length} chars)`, created_at: now }];
  }
  return source.messages.map((m, i) => ({ id: crypto.randomUUID(), role: m.role, content: m.text, created_at: now + i }));
}

// projectRoot/projectError come from a projectOpen() the caller already attempted; failure still produces a usable chat.
export function buildSession(source: ImportSource, projectRoot: string | null, projectError?: string): Session {
  const now = Date.now();
  const note: ChatMessage = { id: crypto.randomUUID(), role: "assistant", content: noteFor(source), created_at: now };
  const messages = [note, ...bodyMessages(source, now + 1)];
  if (projectError) {
    messages.push({ id: crypto.randomUUID(), role: "assistant", content: `> Could not open project: ${projectError}`, created_at: now + messages.length + 1 });
  }
  return {
    id: crypto.randomUUID(),
    title: titleFor(source),
    created_at: now,
    updated_at: now,
    pinned_provider: null,
    project_root: projectError ? null : projectRoot,
    messages,
  };
}
