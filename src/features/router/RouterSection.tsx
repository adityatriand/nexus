const CARDS = [
  { title: "Fall back on", body: "429 rate limit, 5xx, timeout over 30 s, broken tool call (after one repair try)" },
  { title: "Cooldown", body: "Use the provider's Retry-After; else 60 s, doubling up to 10 min" },
  { title: "Daily budget", body: "Counts requests per provider and skips one that reached its daily limit" },
];

export function RouterSection() {
  return (
    <div className="flex flex-col gap-3">
      <h2 className="font-display text-lg font-semibold">Router</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {CARDS.map((c) => (
          <div key={c.title} className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3.5">
            <span className="text-sm font-semibold">{c.title}</span>
            <span className="text-xs text-muted-foreground">{c.body}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
