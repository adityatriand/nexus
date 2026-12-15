import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { Checkpoint } from "@/lib/tauri";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  checkpoints: Checkpoint[];
  onRevert: (ids: number[]) => Promise<{ id: number; ok: boolean; error: string | null }[]>;
};

export function ChangesSheet({ open, onOpenChange, checkpoints, onRevert }: Props) {
  const [errors, setErrors] = useState<Record<number, string>>({});
  const pending = checkpoints.filter((c) => !c.reverted);

  const revert = async (ids: number[]) => {
    const results = await onRevert(ids);
    const next: Record<number, string> = {};
    for (const r of results) if (!r.ok) next[r.id] = r.error ?? "revert failed";
    setErrors((prev) => ({ ...prev, ...next }));
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-96">
        <SheetHeader>
          <SheetTitle>{`Changes · ${pending.length}`}</SheetTitle>
        </SheetHeader>
        <div className="flex flex-col gap-2 overflow-y-auto px-4 pb-4">
          {pending.length > 1 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit"
              onClick={() => revert(pending.map((c) => c.id))}
            >
              Revert all
            </Button>
          )}
          {checkpoints.length === 0 && <p className="text-sm text-muted-foreground">No edits yet.</p>}
          {checkpoints.map((c) => (
            <div key={c.id} className="flex flex-col gap-1 rounded-md border border-border p-2 text-sm">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{c.path}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{new Date(c.ts).toLocaleTimeString()}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">{c.reverted ? "reverted" : "changed"}</span>
                {!c.reverted && (
                  <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => revert([c.id])}>
                    Revert
                  </Button>
                )}
              </div>
              {errors[c.id] && <span className="text-xs text-destructive">{errors[c.id]}</span>}
            </div>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
