import { Check, Square, TriangleAlert, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DoneSummary } from "@/lib/tauri";

type Props = {
  messageId: string;
  done: DoneSummary;
  onUndo?: (messageId: string, checkpointId: number) => Promise<string | null>;
  onOpenChanges: () => void;
};

const STATUS_ICON = { done: Check, stopped: Square, failed: TriangleAlert };
const STATUS_CLASS = { done: "text-success", stopped: "text-muted-foreground", failed: "text-destructive" };
const STATUS_LABEL = { done: "Done", stopped: "Stopped", failed: "Failed" };

// End-of-turn summary: what changed, what ran, whether the check passed — so "are we done?" has an answer.
export function DoneCard({ messageId, done, onUndo, onOpenChanges }: Props) {
  const StatusIcon = STATUS_ICON[done.status];

  return (
    <div className="flex max-w-[75ch] flex-col gap-2 rounded-lg border border-border bg-card p-3 text-sm">
      <div className={`flex items-center gap-1.5 font-medium ${STATUS_CLASS[done.status]}`}>
        <StatusIcon className="size-4 shrink-0" />
        <span>{done.reason ? `${STATUS_LABEL[done.status]}: ${done.reason}` : STATUS_LABEL[done.status]}</span>
      </div>

      {done.files.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{`${done.files.length} file${done.files.length === 1 ? "" : "s"} changed`}</span>
          {done.files.map((f, i) => (
            <div key={i} className="flex items-center gap-2 pl-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={f.path}>
                {f.path}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{`+${f.added} −${f.removed}`}</span>
              {onUndo && f.checkpoint_id !== undefined && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Undo edit to ${f.path}`}
                  onClick={() => onUndo(messageId, f.checkpoint_id!)}
                >
                  <Undo2 className="size-3.5" />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      {done.commands.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{`${done.commands.length} command${done.commands.length === 1 ? "" : "s"}`}</span>
          {done.commands.map((c, i) => (
            <div key={i} className="flex items-center gap-2 pl-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={c.command}>
                {c.command}
              </span>
              <span className={`shrink-0 font-mono text-xs ${c.status === "exit 0" ? "text-success" : "text-destructive"}`}>{c.status}</span>
            </div>
          ))}
        </div>
      )}

      {done.check && (
        <span className={`text-xs ${done.check.ok ? "text-success" : "text-destructive"}`}>
          {`check \`${done.check.command}\` — ${done.check.ok ? "passed" : "failed"}`}
        </span>
      )}

      {(done.files.length > 0 || done.check) && (
        <Button type="button" variant="outline" size="sm" className="w-fit" onClick={onOpenChanges}>
          View changes
        </Button>
      )}
    </div>
  );
}
