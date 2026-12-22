import { useState } from "react";
import { BookOpen, ChevronDown, ChevronRight, FileText, Folder, Search, Terminal, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApprovalCard, type ApprovalDecision } from "@/features/agent/ApprovalCard";
import { commandOutcome, editStats } from "@/features/agent/toolSummary";
import type { ChatMessage, ToolCard as ToolCardData } from "@/lib/tauri";

type Props = {
  message: ChatMessage;
  onDecision?: (toolCallId: string, decision: ApprovalDecision) => void;
  onUndo?: (messageId: string, checkpointId: number) => Promise<string | null>;
};

const VERBS: Record<string, string> = {
  read_file: "Read",
  list_dir: "Listed",
  search: "Searched",
  edit_file: "Edited",
  write_file: "Created",
  run_command: "Ran",
  check: "Ran",
  use_skill: "Loaded skill",
};

// The path/pattern/command/skill name this tool call acted on, straight from its JSON args.
function toolSubject(tool: ToolCardData): string {
  try {
    const parsed = JSON.parse(tool.args) as Record<string, unknown>;
    for (const key of ["path", "command", "pattern", "name"]) {
      if (typeof parsed[key] === "string") return parsed[key] as string;
    }
  } catch {
    // not JSON (e.g. a parse-error placeholder) — no subject to show
  }
  return "";
}

function ToolIcon({ name }: { name: string }) {
  if (name === "search") return <Search className="size-4 shrink-0 text-muted-foreground" />;
  if (name === "list_dir") return <Folder className="size-4 shrink-0 text-muted-foreground" />;
  if (name === "run_command" || name === "check") return <Terminal className="size-4 shrink-0 text-muted-foreground" />;
  if (name === "use_skill") return <BookOpen className="size-4 shrink-0 text-muted-foreground" />;
  return <FileText className="size-4 shrink-0 text-muted-foreground" />;
}

type Tone = "muted" | "success" | "danger";
const TONE_CLASS: Record<Tone, string> = { muted: "text-muted-foreground", success: "text-success", danger: "text-destructive" };

function toolResult(tool: ToolCardData, content: string): { text: string; tone: Tone } {
  if (tool.status === "denied") return { text: "denied", tone: "danger" };
  const outcome = commandOutcome(tool.summary);
  if (outcome) return { text: outcome, tone: outcome === "exit 0" || outcome === "running" ? "success" : "danger" };
  if (tool.status === "failed") return { text: `failed: ${(content || tool.summary).slice(0, 80)}`, tone: "danger" };
  if (tool.status === "applied") return { text: editStats(tool.summary) ?? "applied", tone: "success" };
  // The verb already says Read / Searched / Listed, so the repeated permission note is noise.
  if (tool.summary === "auto-allowed (read)") return { text: "", tone: "muted" };
  return { text: tool.summary, tone: "muted" };
}

// One tool call: a pending approval (full design, needs attention) or its compact finished/auto-allowed line.
export function ToolCard({ message, onDecision, onUndo }: Props) {
  const tool = message.tool;
  const [undoError, setUndoError] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  if (!tool) return null;

  if (tool.status === "pending" && message.tool_call_id && onDecision) {
    const toolCallId = message.tool_call_id;
    return <ApprovalCard tool={tool} onDecision={(decision) => onDecision(toolCallId, decision)} />;
  }

  const handleUndo = async () => {
    if (!onUndo || tool.checkpoint_id === undefined) return;
    setUndoing(true);
    const error = await onUndo(message.id, tool.checkpoint_id);
    setUndoing(false);
    setUndoError(error);
  };

  const verb = VERBS[tool.name] ?? tool.name;
  const subject = toolSubject(tool);
  const result = toolResult(tool, message.content);
  const canUndo = tool.status === "applied" && !tool.reverted && tool.checkpoint_id !== undefined && onUndo;
  const expandable = Boolean(tool.diff || tool.output);

  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <ToolIcon name={tool.name} />
        <span className="shrink-0 text-xs text-muted-foreground">{verb}</span>
        {subject && (
          <span className="min-w-0 flex-1 truncate font-mono text-xs" title={subject}>
            {subject}
          </span>
        )}
        {(tool.reverted || result.text) && (
          <span className={`max-w-[40%] shrink-0 truncate font-mono text-xs ${TONE_CLASS[result.tone]} ${subject ? "" : "flex-1"}`} title={tool.reverted ? "reverted" : result.text}>
            {tool.reverted ? "reverted" : result.text}
          </span>
        )}
        {canUndo && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Undo edit to ${subject}`} disabled={undoing} onClick={handleUndo}>
            <Undo2 className="size-3.5" />
          </Button>
        )}
        {expandable && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={expanded ? "Collapse details" : "Expand details"}
            onClick={() => setExpanded((e) => !e)}
          >
            {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </Button>
        )}
      </div>
      {undoError && <span className="text-xs text-destructive">{undoError}</span>}
      {expanded && tool.diff && (
        <pre className="max-h-80 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-xs">
          {tool.diff.split("\n").map((line, i) => (
            <div key={i} className={line.startsWith("+") ? "text-success" : line.startsWith("-") ? "text-destructive" : ""}>
              {line || " "}
            </div>
          ))}
        </pre>
      )}
      {expanded && tool.output && (
        <pre className="max-h-60 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-xs">{tool.output}</pre>
      )}
    </div>
  );
}
