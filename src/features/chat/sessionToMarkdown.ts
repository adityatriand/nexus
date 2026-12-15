import type { Session } from "@/lib/tauri";

// Pure so it can be unit-tested; the dialog + export_markdown call stays in the caller.
export function sessionToMarkdown(session: Session): string {
  const lines = [`# ${session.title || "New session"}`];
  for (const m of session.messages) {
    if (m.role === "user") {
      lines.push("", "**You:**", m.display ?? m.content);
    } else if (m.role === "tool") {
      if (m.tool) lines.push("", `> ${m.tool.name} — ${m.tool.summary}`);
    } else {
      const who = m.provider ? `**Nexus (${m.provider}${m.model ? ` / ${m.model}` : ""}):**` : "**Nexus:**";
      lines.push("", who, m.content);
    }
  }
  return lines.join("\n");
}
