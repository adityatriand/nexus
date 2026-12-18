import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { AddProviderDialog } from "@/features/providers/AddProviderDialog";
import { ProviderCard } from "@/features/providers/ProviderCard";
import type { ConfigView, ProviderPatch } from "@/lib/tauri";
import { configGet, configRemoveProvider, configSetOrder, configSetProvider } from "@/lib/tauri";

export function ProvidersSection() {
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [error, setError] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const draggedId = useRef<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setConfig(await configGet());
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const move = useCallback(
    async (id: string, direction: -1 | 1) => {
      if (!config) return;
      const ids = config.providers.map((p) => p.id);
      const from = ids.indexOf(id);
      const to = from + direction;
      if (to < 0 || to >= ids.length) return;
      [ids[from], ids[to]] = [ids[to], ids[from]];
      try {
        setConfig(await configSetOrder(ids));
      } catch (e) {
        setError(String(e));
      }
    },
    [config],
  );

  const reorder = useCallback(
    async (overId: string) => {
      const fromId = draggedId.current;
      if (!config || !fromId || fromId === overId) return;
      const ids = config.providers.map((p) => p.id);
      const from = ids.indexOf(fromId);
      const to = ids.indexOf(overId);
      if (from === -1 || to === -1) return;
      ids.splice(to, 0, ids.splice(from, 1)[0]);
      try {
        setConfig(await configSetOrder(ids));
      } catch (e) {
        setError(String(e));
      }
    },
    [config],
  );

  const patch = useCallback(async (id: string, p: ProviderPatch) => {
    try {
      setConfig(await configSetProvider(id, p));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const remove = useCallback(async (id: string) => {
    try {
      setConfig(await configRemoveProvider(id));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end gap-4">
        <div className="flex flex-1 flex-col gap-1">
          <h1 className="font-display text-2xl font-semibold">Providers &amp; keys</h1>
          <p className="text-sm text-muted-foreground">
            Keys are saved on this Mac only, in{" "}
            <code className="font-mono text-foreground">~/Library/Application Support/com.nexus.app/config.json</code> (owner-only
            file, not encrypted).
          </p>
        </div>
      </header>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-col gap-2.5">
        {config?.providers.map((provider, i) => (
          <ProviderCard
            // remount when the saved model or account ID changes elsewhere so the inputs show it
            key={`${provider.id}:${provider.model}:${provider.account_id ?? ""}`}
            provider={provider}
            isFirst={i === 0}
            isLast={i === config.providers.length - 1}
            onMove={(direction) => move(provider.id, direction)}
            onDragStart={() => {
              draggedId.current = provider.id;
            }}
            onDragOver={() => {}}
            onDrop={() => reorder(provider.id)}
            onPatch={(p) => patch(provider.id, p)}
            onRemove={() => remove(provider.id)}
          />
        ))}

        <p className="text-xs text-muted-foreground">
            Drag rows to change the fallback order. Each provider can hold several keys. A rate limit tries the next key, then another free model, then the next provider.
        </p>
        <div>
          <Button type="button" variant="outline" className="h-10" onClick={() => setAddOpen(true)}>
            Add custom provider
          </Button>
        </div>
      </div>

      <AddProviderDialog open={addOpen} onOpenChange={setAddOpen} onAdded={setConfig} />
    </div>
  );
}
