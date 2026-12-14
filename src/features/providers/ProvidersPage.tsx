import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import { AddProviderDialog } from "@/features/providers/AddProviderDialog";
import { Playground } from "@/features/providers/Playground";
import { ProviderCard } from "@/features/providers/ProviderCard";
import type { ConfigView, ImportResult, ProviderPatch } from "@/lib/tauri";
import { configGet, configImportEnv, configRemoveProvider, configSetOrder, configSetProvider } from "@/lib/tauri";

export function ProvidersPage() {
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [error, setError] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [addOpen, setAddOpen] = useState(false);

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

  const handleImport = useCallback(async () => {
    const path = await open({ multiple: false });
    if (!path || Array.isArray(path)) return;
    setImportBusy(true);
    setError("");
    try {
      setImportResult(await configImportEnv(path));
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setImportBusy(false);
    }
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
    <section className="flex flex-col gap-4 p-6">
      <header className="flex flex-col gap-1">
        <h2 className="font-display text-xl font-semibold">Providers & keys</h2>
        <p className="text-sm text-muted-foreground">
          Keys are saved on this Mac only, in{" "}
          <code className="font-mono">~/Library/Application Support/com.nexus.app/config.json</code> (owner-only
          file, not encrypted).
        </p>
      </header>

      <div className="flex items-center gap-3">
        <Button type="button" variant="secondary" className="h-10" disabled={importBusy} onClick={handleImport}>
          {importBusy ? "Importing…" : "Import from .env file"}
        </Button>
        <Button type="button" variant="outline" className="h-10" onClick={() => setAddOpen(true)}>
          Add custom provider
        </Button>
        <p className="text-xs text-muted-foreground">Hidden files show with ⌘⇧. in the picker.</p>
      </div>

      <AddProviderDialog open={addOpen} onOpenChange={setAddOpen} onAdded={setConfig} />

      {importResult && (
        <p className="text-sm text-muted-foreground">
          {importResult.imported.length > 0 && `Imported: ${importResult.imported.join(", ")}`}
          {importResult.imported.length > 0 && importResult.ignored.length > 0 && " — "}
          {importResult.ignored.length > 0 && `Ignored: ${importResult.ignored.join(", ")}`}
          {importResult.imported.length === 0 && importResult.ignored.length === 0 && "Nothing found to import."}
        </p>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-col gap-3">
        {config?.providers.map((provider, i) => (
          <ProviderCard
            // remount when the saved model or account ID changes elsewhere (e.g. .env import) so the inputs show it
            key={`${provider.id}:${provider.model}:${provider.account_id ?? ""}`}
            provider={provider}
            isFirst={i === 0}
            isLast={i === config.providers.length - 1}
            onMoveUp={() => move(provider.id, -1)}
            onMoveDown={() => move(provider.id, 1)}
            onPatch={(p) => patch(provider.id, p)}
            onRemove={() => remove(provider.id)}
          />
        ))}
      </div>

      {config && <Playground providers={config.providers.filter((p) => p.has_key)} />}
    </section>
  );
}
