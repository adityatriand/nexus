import { useEffect, useState } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { chainState, dayKey, isPrivacyBlocked, type Usage } from "@/features/router/router";
import type { ProviderView } from "@/lib/tauri";

function formatMmSs(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function stateText(p: ProviderView, usage: Usage, now: number, invalid: Set<string>, activeId: string | null, privacyGuard: boolean): string {
  if (p.id === activeId) return "active";
  const s = chainState(p, usage, now, invalid, undefined, privacyGuard);
  if (s.ok) return "ready";
  switch (s.blocked) {
    case "cooldown":
      return `cooldown ${formatMmSs(s.until! - now)}`;
    case "rpm":
      return "rpm limit";
    case "daily":
      return "daily limit";
    case "monthly":
      return "monthly limit";
    case "invalid_key":
      return "invalid key";
    case "no_key":
      return "no key";
    case "disabled":
      return "off";
    case "no_vision":
      return "no image model";
    case "privacy":
      return "blocked · privacy";
  }
}

function stateColor(p: ProviderView, usage: Usage, now: number, invalid: Set<string>, activeId: string | null, privacyGuard: boolean): string {
  if (p.id === activeId) return "text-success";
  const s = chainState(p, usage, now, invalid, undefined, privacyGuard);
  if (s.ok) return "text-muted-foreground";
  if (s.blocked === "cooldown") return "text-warning";
  if (s.blocked === "invalid_key") return "text-destructive";
  return "text-muted-foreground";
}

type Props = {
  providers: ProviderView[];
  usage: Usage;
  invalid: Set<string>;
  activeId: string | null;
  lastSwitch: { from: string; reason: string; at: number } | null;
  privacyGuard: boolean;
};

export function RouterPanel({ providers, usage, invalid, activeId, lastSwitch, privacyGuard }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const withKeys = providers.filter((p) => p.has_key);
  const withoutKeys = providers.length - withKeys.length;

  const today = providers.reduce(
    (acc, p) => {
      const pu = usage[p.id];
      if (!pu) return acc;
      const dk = dayKey(p.id, now);
      return {
        requests: acc.requests + (pu.day === dk ? pu.dayCount : 0),
        fallbacks: acc.fallbacks + (pu.fallbacksDay === dk ? pu.fallbacks : 0),
      };
    },
    { requests: 0, fallbacks: 0 },
  );

  return (
    <div className="flex h-full flex-col gap-4 p-4">
      <h2 className="font-display text-sm font-semibold">Router</h2>
      <ol className="flex flex-col gap-2">
        {withKeys.map((p, i) => (
          <li key={p.id} className="flex items-center gap-2 rounded-md border border-border bg-popover px-3 py-2.5">
            <span className="w-4 font-mono text-xs text-muted-foreground">{i + 1}</span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-semibold">{p.name}</span>
              <span className="truncate font-mono text-xs text-muted-foreground">
                {p.model}
                {p.key_count > 1 ? ` · ${p.key_count} keys` : ""}
              </span>
            </span>
            {isPrivacyBlocked(p, usage, now, invalid, privacyGuard) ? (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className={`shrink-0 text-xs ${stateColor(p, usage, now, invalid, activeId, privacyGuard)}`}>
                      {stateText(p, usage, now, invalid, activeId, privacyGuard)}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{p.privacy_note}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            ) : (
              <span className={`shrink-0 text-xs ${stateColor(p, usage, now, invalid, activeId, privacyGuard)}`}>
                {stateText(p, usage, now, invalid, activeId, privacyGuard)}
              </span>
            )}
          </li>
        ))}
      </ol>
      {withoutKeys > 0 && <p className="text-xs text-muted-foreground">{`+${withoutKeys} without a key`}</p>}

      {lastSwitch && (
        <div className="flex flex-col gap-1 rounded-md border border-border bg-popover p-3 text-xs text-muted-foreground">
          <span className="text-sm font-semibold text-foreground">Last fallback</span>
          <span>{`${new Date(lastSwitch.at).toLocaleTimeString()} · ${lastSwitch.from}: ${lastSwitch.reason}`}</span>
        </div>
      )}

      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span className="text-sm font-semibold text-foreground">Today</span>
        <span>{`Requests ${today.requests} · Fallbacks ${today.fallbacks}`}</span>
      </div>
    </div>
  );
}
