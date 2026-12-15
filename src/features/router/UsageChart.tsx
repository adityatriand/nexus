import type { DayStat } from "@/lib/tauri";

const PALETTE = ["bg-primary", "bg-success", "bg-warning", "bg-accent-foreground", "bg-muted-foreground", "bg-destructive"];
// Darker/striped overlay for the failed+rate-limited part of a bar, on top of the provider's base color.
const STRIPE = "repeating-linear-gradient(45deg, rgba(0,0,0,0.35) 0, rgba(0,0,0,0.35) 3px, transparent 3px, transparent 6px)";

function formatDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", day: "numeric" });
}

type Props = {
  stats: DayStat[];
  providerOrder: string[];
  providerNames: Record<string, string>;
};

// Grouped bar chart drawn with plain divs (no chart library): one group per day, one bar per provider.
export function UsageChart({ stats, providerOrder, providerNames }: Props) {
  const days = Array.from(new Set(stats.map((s) => s.day))).sort();
  const providers = providerOrder.filter((id) => stats.some((s) => s.provider === id));

  if (days.length === 0 || providers.length === 0) {
    return <p className="text-sm text-muted-foreground">No requests yet</p>;
  }

  const yMax = Math.max(1, ...stats.map((s) => s.requests));
  const totals = providers.map((id) => {
    const entries = stats.filter((s) => s.provider === id);
    return {
      id,
      requests: entries.reduce((n, s) => n + s.requests, 0),
      ok: entries.reduce((n, s) => n + s.ok, 0),
      failed: entries.reduce((n, s) => n + s.failed, 0),
      rateLimited: entries.reduce((n, s) => n + s.rate_limited, 0),
    };
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        <span className="w-6 shrink-0 text-right text-xs text-muted-foreground">{yMax}</span>
        <div className="flex h-36 flex-1 items-end gap-4 border-b border-border">
          {days.map((day) => (
            <div key={day} className="flex h-full flex-1 flex-col items-center justify-end gap-1.5">
              <div className="flex h-full w-full items-end justify-center gap-1">
                {providers.map((id, i) => {
                  const entry = stats.find((s) => s.day === day && s.provider === id);
                  const requests = entry?.requests ?? 0;
                  const failedCount = (entry?.failed ?? 0) + (entry?.rate_limited ?? 0);
                  const okCount = Math.max(0, requests - failedCount);
                  const color = PALETTE[i % PALETTE.length];
                  return (
                    <div key={id} className="flex h-full w-3 flex-col justify-end" title={`${providerNames[id] ?? id}: ${requests}`}>
                      {failedCount > 0 && (
                        <div className={`w-full ${color}`} style={{ height: `${(failedCount / yMax) * 100}%`, backgroundImage: STRIPE }} />
                      )}
                      {okCount > 0 && <div className={`w-full ${color}`} style={{ height: `${(okCount / yMax) * 100}%` }} />}
                    </div>
                  );
                })}
              </div>
              <span className="text-xs text-muted-foreground">{formatDay(day)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap gap-3 pl-8">
        {providers.map((id, i) => (
          <span key={id} className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`size-2.5 rounded-sm ${PALETTE[i % PALETTE.length]}`} />
            {providerNames[id] ?? id}
          </span>
        ))}
      </div>

      <table className="sr-only">
        <caption>Requests per provider per day</caption>
        <thead>
          <tr>
            <th>Day</th>
            <th>Provider</th>
            <th>Requests</th>
            <th>OK</th>
            <th>Failed</th>
            <th>Rate-limited</th>
          </tr>
        </thead>
        <tbody>
          {stats.map((s) => (
            <tr key={`${s.day}:${s.provider}`}>
              <td>{s.day}</td>
              <td>{providerNames[s.provider] ?? s.provider}</td>
              <td>{s.requests}</td>
              <td>{s.ok}</td>
              <td>{s.failed}</td>
              <td>{s.rate_limited}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="flex flex-col gap-1 border-t border-border pt-3 text-xs text-muted-foreground">
        {totals.map((t) => (
          <span key={t.id}>
            <span className="font-semibold text-foreground">{providerNames[t.id] ?? t.id}</span>
            {` — ${t.requests} requests · ${t.ok} ok · ${t.failed} failed · ${t.rateLimited} rate-limited`}
          </span>
        ))}
      </div>
    </div>
  );
}
