import { useState } from "react";
import { FolderOpen, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { dayKey } from "@/features/router/router";
import type { ProjectInfo, SessionSummary } from "@/lib/tauri";

type Props = {
  sessions: SessionSummary[];
  currentId: string | null;
  project: ProjectInfo | null;
  onNew: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onOpenProject: () => void;
};

export function Sidebar({ sessions, currentId, project, onNew, onOpen, onDelete, onOpenProject }: Props) {
  const [pendingDelete, setPendingDelete] = useState<SessionSummary | null>(null);
  const today = dayKey("local", Date.now());
  const todays = sessions.filter((s) => dayKey("local", s.updated_at) === today);
  const earlier = sessions.filter((s) => dayKey("local", s.updated_at) !== today);

  const group = (label: string, items: SessionSummary[]) =>
    items.length > 0 && (
      <div className="flex flex-col gap-1">
        <h3 className="px-2 text-xs font-medium text-muted-foreground">{label}</h3>
        {items.map((s) => (
          <div key={s.id} className="flex items-center gap-1">
            <button
              type="button"
              data-session-button
              aria-current={s.id === currentId ? "page" : undefined}
              onClick={() => onOpen(s.id)}
              className={`h-9 flex-1 truncate rounded-md px-2 text-left text-sm ${
                s.id === currentId ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent/50"
              }`}
            >
              {s.title || "New session"}
            </button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Delete ${s.title || "session"}`}
              onClick={() => setPendingDelete(s)}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </div>
    );

  return (
    <div className="flex h-full flex-col gap-3 p-2">
      <Button type="button" className="h-10" title="New session (⌘N)" onClick={onNew}>
        <Plus /> New session
      </Button>
      <Button type="button" variant="outline" className="h-10" onClick={onOpenProject}>
        <FolderOpen /> Open project
      </Button>
      {project && (
        <div className="rounded-md border border-border bg-muted/50 px-2 py-1.5 text-xs">
          <p className="truncate font-medium">{project.name}</p>
          <p className="truncate font-mono text-muted-foreground">{project.root}</p>
        </div>
      )}
      <div className="flex flex-col gap-3 overflow-y-auto">
        {group("Today", todays)}
        {group("Earlier", earlier)}
      </div>

      <p className="mt-auto px-2 text-xs text-muted-foreground">Shortcuts: ⌘N new · ⌘K sessions · ⌘, settings</p>

      <Dialog open={pendingDelete !== null} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this session?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {`"${pendingDelete?.title || "New session"}" will be removed. This can't be undone.`}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingDelete(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                if (pendingDelete) onDelete(pendingDelete.id);
                setPendingDelete(null);
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
