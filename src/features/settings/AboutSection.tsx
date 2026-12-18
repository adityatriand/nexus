import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type UpdateStatus = { current: string; latest?: string; available: boolean; url?: string; message: string };
type UpdateProgress = { received: number; total?: number; phase: "download" | "install" };

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AboutSection() {
  const [version, setVersion] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [progress, setProgress] = useState<UpdateProgress>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getVersion().then(setVersion, () => undefined);
  }, []);

  const check = async () => {
    setBusy(true);
    setProgress(undefined);
    setStatus("Checking for updates…");
    let unlisten: (() => void) | undefined;
    try {
      const info = await invoke<UpdateStatus>("check_update");
      if (!info.available || !info.url) {
        setStatus(info.message);
        return;
      }
      setStatus(`Downloading ${info.latest ?? "the update"}…`);
      unlisten = await listen<UpdateProgress>("update-progress", (event) => {
        setProgress(event.payload);
        if (event.payload.phase === "install") setStatus("Installing. Nexus will reopen.");
      });
      await invoke("install_update", { url: info.url });
      setStatus("Installing. Nexus will reopen.");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
      setProgress(undefined);
    } finally {
      unlisten?.();
      setBusy(false);
    }
  };

  const pct = progress?.total ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : undefined;

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h1 className="font-display text-2xl font-semibold">About</h1>
        <p className="text-sm text-muted-foreground">{version ? `Version ${version}` : "Nexus"}</p>
      </header>
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5">
        <p className="text-sm text-muted-foreground">
          Updates come from the shared Drive folder Nexus updates. Checking downloads the new build and replaces the app in
          Applications.
        </p>
        <div>
          <Button type="button" variant="outline" className="h-10" disabled={busy} onClick={() => void check()}>
            {busy ? "Checking…" : "Check for updates"}
          </Button>
        </div>
        {progress && (
          <div
            className="h-1.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-label="Update download"
          >
            <div className="h-full bg-primary" style={{ width: `${pct ?? 30}%` }} />
          </div>
        )}
        {progress?.phase === "download" && progress.total ? (
          <p className="text-xs text-muted-foreground">
            {formatSize(progress.received)} of {formatSize(progress.total)}
          </p>
        ) : null}
        {status && (
          <p className="text-sm text-muted-foreground" role="status">
            {status}
          </p>
        )}
      </div>
    </div>
  );
}
