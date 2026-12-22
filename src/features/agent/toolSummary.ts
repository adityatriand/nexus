// Pure helpers for showing finished tool calls compactly: a one-line "what happened" summary for a
// collapsed group, and small parsers the compact ToolCard/DoneCard rows reuse. No React/Tauri.
import type { ToolCard } from "@/lib/tauri";

export function summarizeSteps(tools: ToolCard[]): string {
  let read = 0;
  let listed = 0;
  let searched = 0;
  let edited = 0;
  let ran = 0;
  let skills = 0;
  for (const t of tools) {
    if (t.name === "read_file") read++;
    else if (t.name === "list_dir") listed++;
    else if (t.name === "search") searched++;
    else if (t.name === "edit_file" || t.name === "write_file") edited++;
    else if (t.name === "run_command" || t.name === "check") ran++;
    else if (t.name === "use_skill") skills++;
  }
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const segments = [
    read > 0 && `read ${plural(read, "file")}`,
    listed > 0 && `listed ${plural(listed, "folder")}`,
    searched > 0 && `searched ${plural(searched, "time")}`,
    edited > 0 && `edited ${plural(edited, "file")}`,
    ran > 0 && `ran ${plural(ran, "command")}`,
    skills > 0 && `loaded ${plural(skills, "skill")}`,
  ].filter((s): s is string => Boolean(s));
  if (segments.length === 0) return "No steps";
  const summary = [segments[0].charAt(0).toUpperCase() + segments[0].slice(1), ...segments.slice(1)].join(" · ");
  const failed = tools.filter((t) => {
    if (t.status === "failed" || t.status === "denied") return true;
    const outcome = commandOutcome(t.summary);
    return outcome !== null && outcome !== "exit 0" && outcome !== "running";
  }).length;
  return failed > 0 ? `${summary} · ${failed} failed` : summary;
}

// edit_file/write_file summary is "<path> +<added> −<removed>"; pull just the stats back off it.
export function editStats(summary: string): string | null {
  return /(\+\d+ −\d+)$/.exec(summary)?.[1] ?? null;
}

// run_command/check summary ends in "— exit <n>" / "— timed out" / "— cancelled" / "— running"
export function commandOutcome(summary: string): string | null {
  return /(exit \d+|timed out|cancelled|running)$/.exec(summary)?.[1] ?? null;
}
