import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ToolCard as ToolCardData } from "@/lib/tauri";

export type ApprovalDecision =
  | { action: "allow" }
  | { action: "allow_session" }
  | { action: "always_allow" }
  | { action: "deny"; note?: string };

type Props = {
  tool: ToolCardData;
  onDecision: (decision: ApprovalDecision) => void;
};

function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="max-h-80 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-xs">
      {diff.split("\n").map((line, i) => (
        <div key={i} className={line.startsWith("+") ? "text-success" : line.startsWith("-") ? "text-destructive" : ""}>
          {line || " "}
        </div>
      ))}
    </pre>
  );
}

// A pending edit_file/write_file/run_command awaiting Allow / Allow-more / Deny from the user.
export function ApprovalCard({ tool, onDecision }: Props) {
  const noteId = useId();
  const [denying, setDenying] = useState(false);
  const [note, setNote] = useState("");
  const isCommand = tool.permission === "command";

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-warning bg-warning/5 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs text-muted-foreground">{tool.name}</span>
        <span className="font-mono text-xs">{tool.summary}</span>
      </div>
      {tool.diff && <DiffView diff={tool.diff} />}
      {!denying ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" className="h-10" onClick={() => onDecision({ action: "allow" })}>
            Allow
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-10"
            onClick={() => onDecision(isCommand ? { action: "always_allow" } : { action: "allow_session" })}
          >
            {isCommand ? "Always allow this exact command" : "Allow edits this session"}
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-10" onClick={() => setDenying(true)}>
            Deny
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <label htmlFor={noteId} className="text-xs text-muted-foreground">
            Deny with a note tells the agent why
          </label>
          <div className="flex gap-2">
            <input
              id={noteId}
              className="h-10 flex-1 rounded-md border border-input bg-transparent px-3 text-sm"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional note"
            />
            <Button
              type="button"
              variant="destructive"
              className="h-10"
              onClick={() => onDecision({ action: "deny", note: note.trim() || undefined })}
            >
              Deny
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
