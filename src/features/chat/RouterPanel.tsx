import { useEffect, useState } from "react";
import { dayKey, stateOf, type Usage } from "@/features/router/router";
import type { ProviderView } from "@/lib/tauri";

function formatMmSs(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function stateText(p: ProviderView, usage: Usage, now: number, invalid: Set<string>, activeId: string | null): string {
  if (p.id === activeId) return "active";
  const s = stateOf(p, usage, now, invalid);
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
  }
}

type Props = {
  providers: ProviderView[];
  usage: Usage;
  invalid: Set<string>;
  activeId: string | null;
  lastSwitch: { from: string; reason: string; at: number } | null;
};

export function RouterPanel({ providers, usage, invalid, activeId, lastSwitch }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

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
      <ul className="flex flex-col gap-2">
        {providers.map((p) => (
          <li key={p.id} className="flex items-center justify-between text-sm">
            <span>{p.name}</span>
            <span className="text-muted-foreground">{stateText(p, usage, now, invalid, activeId)}</span>
          </li>
        ))}
      </ul>

      {lastSwitch && (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span className="font-medium">Last switch</span>
          <span>{`${new Date(lastSwitch.at).toLocaleTimeString()} — ${lastSwitch.from}: ${lastSwitch.reason}`}</span>
        </div>
      )}

      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span className="font-medium">Today</span>
        <span>{`${today.requests} requests · ${today.fallbacks} fallbacks`}</span>
      </div>
    </div>
  );
}
