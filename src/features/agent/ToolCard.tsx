import { useState } from "react";
import { FileText, Search, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApprovalCard, type ApprovalDecision } from "@/features/agent/ApprovalCard";
import type { ChatMessage } from "@/lib/tauri";

type Props = {
  message: ChatMessage;
  onDecision?: (toolCallId: string, decision: ApprovalDecision) => void;
  onUndo?: (messageId: string, checkpointId: number) => Promise<string | null>;
};

function parsedPath(args: string): string | null {
  try {
    const parsed = JSON.parse(args) as Record<string, unknown>;
    return typeof parsed.path === "string" ? parsed.path : null;
  } catch {
    return null;
  }
}

function AutoIcon({ name }: { name: string }) {
  if (name === "search") return <Search className="size-4 shrink-0 text-muted-foreground" />;
  if (name === "run_command") return <Terminal className="size-4 shrink-0 text-muted-foreground" />;
  return <FileText className="size-4 shrink-0 text-muted-foreground" />;
}

// One tool call: an auto-allowed line, a pending approval card, or its terminal result.
export function ToolCard({ message, onDecision, onUndo }: Props) {
  const tool = message.tool;
  const [undoError, setUndoError] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  if (!tool) return null;

  const handleUndo = async () => {
    if (!onUndo || tool.checkpoint_id === undefined) return;
    setUndoing(true);
    const error = await onUndo(message.id, tool.checkpoint_id);
    setUndoing(false);
    setUndoError(error);
  };

  if (tool.status === "auto") {
    const path = parsedPath(tool.args);
    return (
      <div className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3.5 py-2.5 text-sm">
        <AutoIcon name={tool.name} />
        <span className="font-mono">{tool.name}</span>
        {path && <span className="min-w-0 flex-1 truncate text-muted-foreground">{path}</span>}
        <span className={`shrink-0 text-xs text-muted-foreground ${path ? "" : "flex-1"}`}>{tool.summary}</span>
      </div>
    );
  }

  if (tool.status === "pending" && message.tool_call_id && onDecision) {
    const toolCallId = message.tool_call_id;
    return <ApprovalCard tool={tool} onDecision={(decision) => onDecision(toolCallId, decision)} />;
  }

  const borderColor =
    tool.status === "denied" || tool.status === "failed" ? "border-destructive" : tool.status === "applied" ? "border-success" : "border-border";

  const canUndo = tool.status === "applied" && !tool.reverted && tool.checkpoint_id !== undefined && onUndo;

  return (
    <div className={`flex flex-col gap-2 rounded-lg border ${borderColor} bg-card p-3 text-sm`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs text-muted-foreground">{tool.name}</span>
        <span className="text-xs text-muted-foreground">{tool.reverted ? "reverted" : tool.status}</span>
      </div>
      <p>{tool.summary}</p>
      {tool.output && (
        <pre className="max-h-60 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-xs">{tool.output}</pre>
      )}
      {canUndo && (
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" className="h-7 w-fit" disabled={undoing} onClick={handleUndo}>
            {undoing ? "Undoing…" : "Undo"}
          </Button>
          {undoError && <span className="text-xs text-destructive">{undoError}</span>}
        </div>
      )}
    </div>
  );
}
