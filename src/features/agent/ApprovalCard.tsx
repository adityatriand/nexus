import { useId, useState } from "react";
import { Pencil, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

// edit_file/write_file summary is "<path> +<added> −<removed>"; split it so the stats can sit on their own line.
function splitEditSummary(summary: string): { path: string; stats: string | null } {
  const match = /^(.*) (\+\d+ −\d+)$/.exec(summary);
  return match ? { path: match[1], stats: match[2] } : { path: summary, stats: null };
}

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
  const { path, stats } = isCommand ? { path: tool.summary, stats: null } : splitEditSummary(tool.summary);

  return (
    <div
      className={`flex flex-col gap-3 overflow-hidden rounded-lg border text-sm ${
        isCommand ? "border-dashed border-input bg-card" : "border-warning bg-warning/5"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2.5 px-3.5 py-2.5">
        {isCommand ? <Terminal className="size-4 shrink-0 text-muted-foreground" /> : <Pencil className="size-4 shrink-0 text-warning" />}
        <span className="font-mono text-xs">{tool.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs">{path}</span>
        <span className={`shrink-0 text-xs ${isCommand ? "text-muted-foreground" : "text-warning"}`}>
          {stats ? `waiting for you · ${stats}` : "waiting for you"}
        </span>
      </div>
      {tool.diff && (
        <div className="px-3.5">
          <DiffView diff={tool.diff} />
        </div>
      )}
      <div className="flex flex-col gap-2 border-t border-border px-3.5 py-3">
        {!denying ? (
          <div className="flex flex-wrap items-center gap-2">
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
            <span className="ml-auto text-xs text-muted-foreground">Deny with a note tells the agent why</span>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Label htmlFor={noteId} className="text-xs text-muted-foreground">
              Deny with a note tells the agent why
            </Label>
            <div className="flex gap-2">
              <Input id={noteId} className="h-10 flex-1" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note" />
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
    </div>
  );
}
