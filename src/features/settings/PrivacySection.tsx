import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { PrivacyChoices } from "@/features/settings/PrivacyChoices";
import type { ConfigView, PrivacySettings, ProviderView } from "@/lib/tauri";
import { configGet, configSetProvider, privacyGet, privacyProjectSet, privacySet } from "@/lib/tauri";

const PROTECTIONS = [
  "Secret files are never read or searched: .env, private keys, keystores, credential files, .npmrc/.netrc, *.tfstate…",
  "Secrets in messages, files and command output are replaced with [REDACTED] before any request.",
  "Config, sessions, checkpoints and logs stay on this Mac (owner-only files).",
  "The usage log keeps provider, status and timing only — never prompt text.",
  "A local model (custom provider on http://localhost) never leaves the Mac.",
];

type Props = { project: { name: string; root: string } | null };

export function PrivacySection({ project }: Props) {
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [privacy, setPrivacy] = useState<PrivacySettings>({ guard: true, project: null, effective: true });
  const [error, setError] = useState("");
  const [confirmTarget, setConfirmTarget] = useState<ProviderView | null>(null);

  useEffect(() => {
    configGet()
      .then(setConfig)
      .catch((e) => setError(String(e)));
    privacyGet()
      .then(setPrivacy)
      .catch(() => {});
    // the open project can change while Settings isn't mounted; re-read once it's back
  }, [project]);

  const toggleGuard = useCallback(async (checked: boolean) => {
    try {
      setPrivacy(await privacySet(checked));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const setProjectPrivacy = useCallback(async (next: boolean | null) => {
    try {
      setPrivacy(await privacyProjectSet(next));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const setPrivate = useCallback(async (provider: ProviderView, treatAsPrivate: boolean) => {
    try {
      setConfig(await configSetProvider(provider.id, { trains_on_data: !treatAsPrivate }));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const providers = config?.providers ?? [];

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h1 className="font-display text-2xl font-semibold">Privacy</h1>
        <p className="text-sm text-muted-foreground">
          Nexus only sends your code to providers whose terms say they don&apos;t train on it. Everything else stays on this Mac.
        </p>
      </header>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5">
        <h2 className="text-sm font-semibold">Default for all projects</h2>
        <Label className="flex h-9 cursor-pointer items-center gap-2 text-sm">
          <Switch checked={privacy.guard} onCheckedChange={toggleGuard} />
          Block providers that may train on your data
        </Label>
        <p className="pl-10 text-xs text-muted-foreground">
          When on, Nexus refuses to send to a provider marked "may train", even if it's next in the fallback order.
        </p>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5">
        <h2 className="text-sm font-semibold">This project</h2>
        {project ? (
          <>
            <p className="text-xs text-muted-foreground">
              {`${project.name} is currently `}
              <span className={privacy.effective ? "text-success" : "text-warning"}>{privacy.effective ? "private" : "open"}</span>.
            </p>
            <PrivacyChoices privacy={privacy} onSelect={setProjectPrivacy} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Open a project to set its own privacy.</p>
        )}
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5">
        <h2 className="text-sm font-semibold">Providers</h2>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th className="py-1.5 font-medium">Provider</th>
              <th className="py-1.5 font-medium">Trains on your data</th>
              <th className="py-1.5 font-medium">Note</th>
              <th className="py-1.5 font-medium">Treat as private</th>
            </tr>
          </thead>
          <tbody>
            {providers.map((p) => (
              <tr key={p.id} className="border-t border-border">
                <td className="py-2 font-semibold">{p.name}</td>
                <td className="py-2">
                  <Badge variant="outline" className={p.trains_on_data ? "text-warning" : "text-success"}>
                    {p.trains_on_data ? "may train" : "doesn't train"}
                  </Badge>
                </td>
                <td className="py-2 text-xs text-muted-foreground">{p.privacy_note}</td>
                <td className="py-2">
                  <Switch
                    aria-label={`Treat ${p.name} as private`}
                    checked={!p.trains_on_data}
                    onCheckedChange={(checked) => (checked && p.trains_on_data ? setConfirmTarget(p) : setPrivate(p, checked))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {providers.length === 0 && <p className="text-sm text-muted-foreground">No providers configured yet.</p>}
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5">
        <h2 className="text-sm font-semibold">Always protected</h2>
        <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          {PROTECTIONS.map((line) => (
            <li key={line} className="flex gap-2">
              <span aria-hidden="true">•</span>
              <span>{line}</span>
            </li>
          ))}
        </ul>
      </div>

      <Dialog open={confirmTarget !== null} onOpenChange={(open) => !open && setConfirmTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark {confirmTarget?.name} as private?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">Only do this if you have a paid plan or a data agreement with this provider.</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={async () => {
                if (confirmTarget) await setPrivate(confirmTarget, true);
                setConfirmTarget(null);
              }}
            >
              Mark as private
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
