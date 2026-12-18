import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { chainState, isPrivacyBlocked, type Usage } from "@/features/router/router";
import { UsageChart } from "@/features/router/UsageChart";
import type { ConfigView, DayStat, ProviderView } from "@/lib/tauri";
import { configGet, privacyGet, routerStats, usageLoad } from "@/lib/tauri";

const RULES = [
  { title: "Fall back on", body: "429 tries the next key, then another free model on that provider, then the next provider. 5xx and timeouts skip the provider." },
  { title: "Cooldown", body: "A rate limit cools that key and model only. Use Retry-After; else 60 s, doubling up to 10 min" },
  { title: "Daily budget", body: "Counts requests per key and skips a key that reached its limit. The other keys keep going." },
];

function formatMmSs(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// Settings has no runtime "invalid key" tracking (that lives in the chat session), so it only reads config + saved usage.
function stateInfo(p: ProviderView, usage: Usage, now: number, privacyGuard: boolean): { text: string; className: string } {
  const s = chainState(p, usage, now, new Set(), undefined, privacyGuard);
  if (s.ok) return { text: "ready", className: "text-success" };
  switch (s.blocked) {
    case "cooldown":
      return { text: `cooldown ${formatMmSs(s.until! - now)}`, className: "text-warning" };
    case "rpm":
      return { text: "rpm limit", className: "text-warning" };
    case "daily":
      return { text: "daily limit", className: "text-warning" };
    case "monthly":
      return { text: "monthly limit", className: "text-warning" };
    case "invalid_key":
      return { text: "invalid key", className: "text-destructive" };
    case "no_key":
      return { text: "no key", className: "text-muted-foreground" };
    case "disabled":
      return { text: "off", className: "text-muted-foreground" };
    case "no_vision":
      return { text: "no image model", className: "text-muted-foreground" };
    case "privacy":
      return { text: "blocked · privacy", className: "text-muted-foreground" };
  }
}

type Props = { onNavigate: (section: string) => void };

export function RouterSection({ onNavigate }: Props) {
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [usage, setUsage] = useState<Usage>({});
  const [stats, setStats] = useState<DayStat[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState("");
  const [privacyGuard, setPrivacyGuard] = useState(true);

  useEffect(() => {
    configGet()
      .then(setConfig)
      .catch((e) => setError(String(e)));
    usageLoad()
      .then((u) => setUsage(u as Usage))
      .catch(() => {});
    routerStats(7)
      .then(setStats)
      .catch(() => {});
    privacyGet()
      .then((p) => setPrivacyGuard(p.effective))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const providers = config?.providers ?? [];
  const providerNames = Object.fromEntries(providers.map((p) => [p.id, p.name]));

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h1 className="font-display text-2xl font-semibold">Router</h1>
        <p className="text-sm text-muted-foreground">
          Nexus sends each request to the first ready key and model, then the next free model on that provider, then the next provider.
        </p>
      </header>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-sm font-semibold">Fallback chain</h2>
          <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => onNavigate("providers")}>
            Change order in Providers &amp; keys
          </Button>
        </div>
        <ol className="flex flex-col gap-2">
          {providers.map((p, i) => {
            const info = stateInfo(p, usage, now, privacyGuard);
            const blockedByPrivacy = isPrivacyBlocked(p, usage, now, new Set(), privacyGuard);
            return (
              <li key={p.id} className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
                <span className="w-4 shrink-0 font-mono text-xs text-muted-foreground">{i + 1}</span>
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="truncate text-sm font-semibold">{p.name}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">{p.model}</span>
                  {p.vision_model && <Badge variant="outline">{p.vision_model}</Badge>}
                </span>
                {blockedByPrivacy ? (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className={`shrink-0 text-xs ${info.className}`}>{info.text}</span>
                      </TooltipTrigger>
                      <TooltipContent>{p.privacy_note}</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                ) : (
                  <span className={`shrink-0 text-xs ${info.className}`}>{info.text}</span>
                )}
              </li>
            );
          })}
          {providers.length === 0 && <p className="text-sm text-muted-foreground">No providers configured yet.</p>}
        </ol>
      </div>

      <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5">
        <h2 className="text-sm font-semibold">Usage · last 7 days</h2>
        <UsageChart stats={stats} providerOrder={providers.map((p) => p.id)} providerNames={providerNames} />
      </div>

      <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5">
        <h2 className="text-sm font-semibold">Rules</h2>
        <dl className="flex flex-col gap-2.5">
          {RULES.map((r) => (
            <div key={r.title} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
              <dt className="shrink-0 text-sm font-semibold sm:w-32">{r.title}</dt>
              <dd className="text-xs text-muted-foreground">{r.body}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
