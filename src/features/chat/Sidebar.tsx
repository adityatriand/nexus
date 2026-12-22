import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { FolderOpen, FolderPlus, Import, MessageSquare, MoreHorizontal, Plus, Search, Settings as SettingsIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { sessionToMarkdown } from "@/features/chat/sessionToMarkdown";
import { dayKey } from "@/features/router/router";
import type { SessionHit, SessionSummary } from "@/lib/tauri";
import { exportMarkdown, sessionLoad, sessionsSearch } from "@/lib/tauri";

type Props = {
  sessions: SessionSummary[];
  currentId: string | null;
  onNew: (projectRoot: string | null) => void;
  onChooseFolder: () => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onOpenSettings: (section?: string) => void;
  onImportChat: () => void;
};

const DAY_MS = 86_400_000;

export function Sidebar({
  sessions,
  currentId,
  onNew,
  onChooseFolder,
  onOpen,
  onDelete,
  onRename,
  onOpenSettings,
  onImportChat,
}: Props) {
  const [newOpen, setNewOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<SessionSummary | null>(null);
  const [pendingRename, setPendingRename] = useState<{ id: string; title: string } | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SessionHit[]>([]);
  const recents = [...new Set(sessions.map((s) => s.project_root).filter((r): r is string => Boolean(r)))].slice(0, 5);
  const now = Date.now();
  const today = dayKey("local", now);
  const yesterday = dayKey("local", now - DAY_MS);
  const todays = sessions.filter((s) => dayKey("local", s.updated_at) === today);
  const yesterdays = sessions.filter((s) => dayKey("local", s.updated_at) === yesterday);
  const earlier = sessions.filter((s) => s.updated_at < now && dayKey("local", s.updated_at) !== today && dayKey("local", s.updated_at) !== yesterday);

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    const timer = setTimeout(() => {
      sessionsSearch(query)
        .then(setResults)
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  const handleExport = async (id: string, title: string) => {
    const session = await sessionLoad(id);
    const path = await save({ defaultPath: `${title || "New session"}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (!path) return;
    await exportMarkdown(path, sessionToMarkdown(session));
  };

  const row = (id: string, title: string, snippet?: string) => (
    <div key={id} className="group flex items-center gap-1">
      <button
        type="button"
        data-session-button
        aria-current={id === currentId ? "page" : undefined}
        onClick={() => onOpen(id)}
        className={`flex h-auto min-h-9 flex-1 flex-col items-start justify-center gap-0.5 truncate rounded-md px-2 py-1 text-left text-sm ${
          id === currentId ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent/50"
        }`}
      >
        <span className="w-full truncate">{title || "New session"}</span>
        {snippet && <span className="w-full truncate text-xs text-muted-foreground">{snippet}</span>}
      </button>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for ${title || "session"}`}
            className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
          >
            <MoreHorizontal />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-48 p-1">
          <button
            type="button"
            onClick={() => {
              setPendingRename({ id, title });
              setRenameTitle(title);
            }}
            className="flex h-9 w-full items-center rounded-md px-2 text-left text-sm hover:bg-accent/50"
          >
            Rename
          </button>
          <button
            type="button"
            onClick={() => handleExport(id, title)}
            className="flex h-9 w-full items-center rounded-md px-2 text-left text-sm hover:bg-accent/50"
          >
            Export to Markdown
          </button>
          <button
            type="button"
            onClick={() => setPendingDelete({ id, title, updated_at: now })}
            className="flex h-9 w-full items-center rounded-md px-2 text-left text-sm text-destructive hover:bg-accent/50"
          >
            Delete
          </button>
        </PopoverContent>
      </Popover>
    </div>
  );

  const group = (label: string, items: SessionSummary[]) =>
    items.length > 0 && (
      <div className="flex flex-col gap-1">
        <h3 className="px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{label}</h3>
        {items.map((s) => row(s.id, s.title))}
      </div>
    );

  return (
    <div className="flex h-full flex-col gap-4 p-2">
      <div data-tauri-drag-region className="flex items-center gap-2 px-2 pt-[28px] pb-1">
        <img src="/nexus-mark.svg" alt="" width={24} height={24} />
        <span className="font-display text-lg font-semibold tracking-wide">nexus</span>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex gap-2">
          <Popover open={newOpen} onOpenChange={setNewOpen}>
            <PopoverTrigger asChild>
              <Button type="button" className="h-9 flex-1" title="New session (⌘N starts in the current project)">
                <Plus /> New session
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-64 p-1">
              {recents.length > 0 && <p className="px-2 pt-1 pb-0.5 text-xs text-muted-foreground">Recent projects</p>}
              {recents.map((root) => (
                <button
                  key={root}
                  type="button"
                  title={root}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                  onClick={() => {
                    setNewOpen(false);
                    onNew(root);
                  }}
                >
                  <FolderOpen />
                  <span className="truncate">{root.split("/").filter(Boolean).pop() ?? root}</span>
                </button>
              ))}
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                onClick={() => {
                  setNewOpen(false);
                  onChooseFolder();
                }}
              >
                <FolderPlus /> Choose folder…
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                onClick={() => {
                  setNewOpen(false);
                  onNew(null);
                }}
              >
                <MessageSquare /> No project (chat only)
              </button>
            </PopoverContent>
          </Popover>
          <Button type="button" variant="outline" size="icon" aria-label="Import chat" title="Import chat" onClick={onImportChat}>
            <Import />
          </Button>
        </div>
        {sessions.length > 0 && (
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              aria-label="Search sessions"
              placeholder="Search sessions"
              className="h-9 pl-9 text-sm"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
      </div>

      <nav aria-label="Sessions" className="flex flex-col gap-3 overflow-y-auto">
        {query.trim() ? (
          <div className="flex flex-col gap-1">
            {results.map((r) => row(r.id, r.title, r.snippet))}
            {results.length === 0 && <p className="px-2 text-xs text-muted-foreground">No matches.</p>}
          </div>
        ) : (
          <>
            {group("Today", todays)}
            {group("Yesterday", yesterdays)}
            {group("Earlier", earlier)}
          </>
        )}
      </nav>

      <div className="mt-auto flex flex-col gap-1 border-t border-border pt-3">
        <button
          type="button"
          onClick={() => onOpenSettings()}
          className="flex h-10 items-center gap-2 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground"
        >
          <SettingsIcon className="size-4" /> Settings
        </button>
      </div>

      <Dialog
        open={pendingRename !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRename(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename session</DialogTitle>
          </DialogHeader>
          <Input
            aria-label="Session name"
            value={renameTitle}
            autoFocus
            onChange={(e) => setRenameTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !pendingRename || !renameTitle.trim()) return;
              onRename(pendingRename.id, renameTitle.trim());
              setPendingRename(null);
            }}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingRename(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!renameTitle.trim()}
              onClick={() => {
                if (!pendingRename || !renameTitle.trim()) return;
                onRename(pendingRename.id, renameTitle.trim());
                setPendingRename(null);
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
