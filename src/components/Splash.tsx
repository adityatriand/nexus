import { useEffect, useState } from "react";
import { soundPlay } from "@/lib/tauri";

// Keep in sync with the .splash-* timings in index.css
const HOLD_MS = 2000;
const EXIT_MS = 450;
const REDUCED_HOLD_MS = 600;

const WORD = "nexus";
// Nodes in the order the N path reaches them; the last (amber) one is the fallback
const NODES = [
  { cx: 16, cy: 47, fill: "var(--primary)" },
  { cx: 16, cy: 17, fill: "var(--primary)" },
  { cx: 48, cy: 47, fill: "var(--primary)" },
  { cx: 48, cy: 17, fill: "var(--warning)" },
];

// StrictMode runs effects twice in dev; the launch sound must play once
let soundPlayed = false;

export function Splash({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!soundPlayed) {
      soundPlayed = true;
      void soundPlay("splash").catch(() => {});
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hold = reduced ? REDUCED_HOLD_MS : HOLD_MS;
    const leave = setTimeout(() => setLeaving(true), hold);
    const done = setTimeout(onDone, hold + EXIT_MS);
    return () => {
      clearTimeout(leave);
      clearTimeout(done);
    };
  }, [onDone]);

  return (
    <div
      role="status"
      aria-label="Nexus is starting"
      className={`splash fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-background ${leaving ? "splash-leave" : ""}`}
    >
      <svg width="112" height="112" viewBox="0 0 64 64" aria-hidden="true" className="overflow-visible">
        <path
          className="splash-path"
          d="M16 47V17l32 30V17"
          pathLength={100}
          fill="none"
          stroke="var(--primary)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle className="splash-halo" cx="48" cy="17" r="5.5" fill="var(--warning)" />
        {NODES.map((n, i) => (
          <circle
            key={i}
            className="splash-node"
            style={{ animationDelay: `${150 + i * 220}ms` }}
            cx={n.cx}
            cy={n.cy}
            r="5.5"
            fill={n.fill}
          />
        ))}
      </svg>
      <div className="flex flex-col items-center gap-2">
        <h1 className="font-display text-4xl font-semibold tracking-wide" aria-label={WORD}>
          {[...WORD].map((ch, i) => (
            <span key={i} aria-hidden="true" className="splash-letter inline-block" style={{ animationDelay: `${850 + i * 60}ms` }}>
              {ch}
            </span>
          ))}
        </h1>
        <p className="splash-tagline text-sm text-muted-foreground">coding agent on free LLMs</p>
      </div>
    </div>
  );
}
