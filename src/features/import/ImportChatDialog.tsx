import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { buildSession } from "@/features/import/buildSession";
import type { ChatMeta, ProjectInfo, Session } from "@/lib/tauri";
import { importList, importRead, projectOpen } from "@/lib/tauri";

const PASTE_CAP = 30_000;
const TABS = [
  { id: "claude", label: "Claude Code" },
  { id: "cursor", label: "Cursor" },
  { id: "paste", label: "Paste" },
] as const;
type TabId = (typeof TABS)[number]["id"];

function timeAgo(ts: number): string {
  const mins = Math.floor((Date.now() - ts) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onContinue: (session: Session, project: ProjectInfo | null) => void;
};

export function ImportChatDialog({ open, onOpenChange, onContinue }: Props) {
  const [tab, setTab] = useState<TabId>("claude");
  const [lists, setLists] = useState<Record<"claude" | "cursor", ChatMeta[] | null>>({ claude: null, cursor: null });
  const [loading, setLoading] = useState<Record<"claude" | "cursor", boolean>>({ claude: false, cursor: false });
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [pasteFolder, setPasteFolder] = useState("");
  const [continuing, setContinuing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedId(null);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || tab === "paste" || lists[tab] !== null) return;
    setLoading((l) => ({ ...l, [tab]: true }));
    importList(tab)
      .then((list) => setLists((ls) => ({ ...ls, [tab]: list })))
      .catch(() => setLists((ls) => ({ ...ls, [tab]: [] })))
      .finally(() => setLoading((l) => ({ ...l, [tab]: false })));
  }, [open, tab, lists]);

  async function handleBrowse() {
    const path = await openDialog({ directory: true });
    if (path && !Array.isArray(path)) setPasteFolder(path);
  }

  async function openProjectFor(path: string | null): Promise<{ project: ProjectInfo | null; error?: string }> {
    if (!path) return { project: null };
    try {
      return { project: await projectOpen(path) };
    } catch (e) {
      return { project: null, error: String(e) };
    }
  }

  async function handleContinue() {
    setError(null);
    setContinuing(true);
    try {
      if (tab === "paste") {
        const text = pasteText.trim();
        if (!text) return;
        const folder = pasteFolder.trim() || null;
        const { project, error: projectError } = await openProjectFor(folder);
        onContinue(buildSession({ kind: "paste", text }, project?.root ?? folder, projectError), project);
      } else {
        const meta = (lists[tab] ?? []).find((m) => m.id === selectedId);
        if (!meta) return;
        const messages = await importRead(tab, meta.id);
        const { project, error: projectError } = await openProjectFor(meta.project_path);
        onContinue(buildSession({ kind: tab, meta, messages }, project?.root ?? meta.project_path, projectError), project);
      }
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setContinuing(false);
    }
  }

  function renderChatTab(source: "claude" | "cursor") {
    const q = query.toLowerCase();
    const filtered = (lists[source] ?? []).filter((m) => `${m.title} ${m.project_path ?? ""}`.toLowerCase().includes(q));
    return (
      <div className="flex flex-1 flex-col gap-2 overflow-hidden">
        <Input placeholder="Search by title or project" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search sessions" />
        <div className="max-h-80 flex-1 overflow-y-auto rounded-md border border-border">
          {loading[source] ? (
            <p className="p-4 text-sm text-muted-foreground">Loading…</p>
          ) : filtered.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              {source === "claude" ? "No Claude Code sessions found" : "Cursor history not found"}
            </p>
          ) : (
            filtered.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setSelectedId(m.id)}
                aria-pressed={selectedId === m.id}
                className={`flex w-full flex-col gap-0.5 border-b border-border px-3 py-2 text-left last:border-b-0 ${
                  selectedId === m.id ? "bg-accent" : "hover:bg-accent/50"
                }`}
              >
                <span className="truncate text-sm font-medium">{m.title || "Untitled"}</span>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  {m.project_path && <span className="min-w-0 truncate font-mono">{m.project_path}</span>}
                  <span className="shrink-0">{timeAgo(m.updated_at)}</span>
                  <span className="shrink-0">{m.messages} messages</span>
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    );
  }

  const continueDisabled = continuing || (tab === "paste" ? !pasteText.trim() : !selectedId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Import chat</DialogTitle>
        </DialogHeader>

        <div role="tablist" aria-label="Continue a chat from" className="flex gap-1 border-b border-border">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`import-tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`import-panel-${t.id}`}
              onClick={() => setTab(t.id)}
              className={`px-3 py-2 text-sm font-medium ${
                tab === t.id ? "border-b-2 border-primary text-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`import-panel-${tab}`} aria-labelledby={`import-tab-${tab}`} className="flex flex-1 flex-col gap-3 overflow-hidden">
          {tab === "paste" ? (
            <div className="flex flex-1 flex-col gap-3">
              <Textarea
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value.slice(0, PASTE_CAP))}
                placeholder="Paste a conversation from any tool (Cursor, ChatGPT, Claude.ai…)"
                className="min-h-40 flex-1"
                aria-label="Pasted conversation"
              />
              <span className="self-end text-xs text-muted-foreground">
                {pasteText.length.toLocaleString()} / {PASTE_CAP.toLocaleString()}
              </span>
              <div className="flex items-center gap-2">
                <Input
                  value={pasteFolder}
                  onChange={(e) => setPasteFolder(e.target.value)}
                  placeholder="Project folder (optional)"
                  aria-label="Project folder"
                />
                <Button type="button" variant="outline" onClick={handleBrowse}>
                  Browse
                </Button>
              </div>
            </div>
          ) : (
            renderChatTab(tab)
          )}
        </div>

        {error && <p className="text-sm text-destructive">{error}</p>}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={handleContinue} disabled={continueDisabled}>
            {continuing ? "Continuing…" : "Continue"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
