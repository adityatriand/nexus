import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FolderPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ContextFolder } from "@/lib/tauri";
import { contextSet } from "@/lib/tauri";

type Props = { folders: ContextFolder[]; onChange: (folders: ContextFolder[]) => void };

// Context folders the agent reads first (read-only docs); max 5, enforced by the Rust side.
export function ContextFolders({ folders, onChange }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function apply(paths: string[]) {
    setError(null);
    setBusy(true);
    try {
      onChange(await contextSet(paths));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleAdd() {
    const picked = await openDialog({ directory: true, multiple: true });
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    await apply([...folders.map((f) => f.path), ...paths]);
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-9 items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground"
        >
          <FolderPlus className="size-4 shrink-0" />
          Context folders · {folders.length}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-80 flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          Docs the agent reads first (read-only), e.g. others/docs/grill-me/&lt;project&gt;/&lt;branch&gt;
        </p>
        {folders.length === 0 && <p className="text-sm text-muted-foreground">No context folders yet.</p>}
        {folders.map((f) => (
          <div key={f.path} className="flex items-center gap-1">
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{f.path}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${f.path}`}
              onClick={() => apply(folders.filter((o) => o.path !== f.path).map((o) => o.path))}
            >
              <X />
            </Button>
          </div>
        ))}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button type="button" variant="outline" size="sm" onClick={handleAdd} disabled={busy}>
          Add folder
        </Button>
      </PopoverContent>
    </Popover>
  );
}
