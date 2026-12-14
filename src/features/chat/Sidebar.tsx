import { useState } from "react";
import { BookOpen, FolderOpen, Import, Plus, Settings as SettingsIcon, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ContextFolders } from "@/features/chat/ContextFolders";
import { dayKey } from "@/features/router/router";
import type { ContextFolder, ProjectInfo, SessionSummary } from "@/lib/tauri";

type Props = {
  sessions: SessionSummary[];
  currentId: string | null;
  project: ProjectInfo | null;
  onNew: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onOpenProject: () => void;
  onOpenSettings: (section?: string) => void;
  onImportChat: () => void;
  onContextChange: (context: ContextFolder[]) => void;
};

const DAY_MS = 86_400_000;

export function Sidebar({
  sessions,
  currentId,
  project,
  onNew,
  onOpen,
  onDelete,
  onOpenProject,
  onOpenSettings,
  onImportChat,
  onContextChange,
}: Props) {
  const [pendingDelete, setPendingDelete] = useState<SessionSummary | null>(null);
  const now = Date.now();
  const today = dayKey("local", now);
  const yesterday = dayKey("local", now - DAY_MS);
  const todays = sessions.filter((s) => dayKey("local", s.updated_at) === today);
  const yesterdays = sessions.filter((s) => dayKey("local", s.updated_at) === yesterday);
  const earlier = sessions.filter((s) => s.updated_at < now && dayKey("local", s.updated_at) !== today && dayKey("local", s.updated_at) !== yesterday);

  const group = (label: string, items: SessionSummary[]) =>
    items.length > 0 && (
      <div className="flex flex-col gap-1">
        <h3 className="px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{label}</h3>
        {items.map((s) => (
          <div key={s.id} className="group flex items-center gap-1">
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
              className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
              onClick={() => setPendingDelete(s)}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </div>
    );

  return (
    <div className="flex h-full flex-col gap-4 p-2">
      <div data-tauri-drag-region className="flex items-center gap-2 px-2 pt-[28px] pb-1">
        <img src="/nexus-mark.svg" alt="" width={24} height={24} />
        <span className="font-display text-lg font-semibold tracking-wide">nexus</span>
      </div>

      <button
        type="button"
        onClick={onOpenProject}
        className="flex min-h-11 items-center gap-2 rounded-md border border-border bg-popover px-3 py-2 text-left"
      >
        <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
        {project ? (
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-semibold">{project.name}</span>
            <span className="truncate font-mono text-xs text-muted-foreground">{project.root}</span>
          </span>
        ) : (
          <span className="text-sm font-semibold">Open project</span>
        )}
      </button>

      {project && <ContextFolders folders={project.context} onChange={onContextChange} />}

      <Button type="button" className="h-11" title="New session (⌘N)" onClick={onNew}>
        <Plus /> New session
      </Button>

      <button
        type="button"
        onClick={onImportChat}
        className="flex h-9 items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground"
      >
        <Import className="size-4 shrink-0" /> Import chat
      </button>

      <nav aria-label="Sessions" className="flex flex-col gap-3 overflow-y-auto">
        {group("Today", todays)}
        {group("Yesterday", yesterdays)}
        {group("Earlier", earlier)}
      </nav>

      <div className="mt-auto flex flex-col gap-1 border-t border-border pt-3">
        <button
          type="button"
          onClick={() => onOpenSettings("skills")}
          className="flex h-10 items-center gap-2 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground"
        >
          <BookOpen className="size-4" /> Skills &amp; commands
        </button>
        <button
          type="button"
          onClick={() => onOpenSettings()}
          className="flex h-10 items-center gap-2 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground"
        >
          <SettingsIcon className="size-4" /> Settings
        </button>
      </div>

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
