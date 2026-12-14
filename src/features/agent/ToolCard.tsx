import { ApprovalCard, type ApprovalDecision } from "@/features/agent/ApprovalCard";
import type { ChatMessage } from "@/lib/tauri";

type Props = {
  message: ChatMessage;
  onDecision?: (toolCallId: string, decision: ApprovalDecision) => void;
};

// One tool call: an auto-allowed read line, a pending approval card, or its terminal result.
export function ToolCard({ message, onDecision }: Props) {
  const tool = message.tool;
  if (!tool) return null;

  if (tool.status === "auto") {
    return <p className="font-mono text-xs text-muted-foreground">{`${tool.name} — ${tool.summary}`}</p>;
  }

  if (tool.status === "pending" && message.tool_call_id && onDecision) {
    const toolCallId = message.tool_call_id;
    return <ApprovalCard tool={tool} onDecision={(decision) => onDecision(toolCallId, decision)} />;
  }

  const borderColor =
    tool.status === "denied" || tool.status === "failed" ? "border-destructive" : tool.status === "applied" ? "border-success" : "border-border";

  return (
    <div className={`flex flex-col gap-2 rounded-lg border ${borderColor} bg-card p-3 text-sm`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs text-muted-foreground">{tool.name}</span>
        <span className="text-xs text-muted-foreground">{tool.status}</span>
      </div>
      <p>{tool.summary}</p>
      {tool.output && (
        <pre className="max-h-60 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-xs">{tool.output}</pre>
      )}
    </div>
  );
}
