// Pure router logic: which provider to use next, usage bookkeeping, outcome classification.
// No React, no Tauri calls — callers persist Usage via usage_save.
import type { ProviderView } from "@/lib/tauri";

export type ProviderUsage = {
  cooldownUntil: number;
  failStreak: number;
  day: string;
  dayCount: number;
  month: string;
  monthCount: number;
  recent: number[]; // send timestamps, last 60s
  fallbacksDay: string;
  fallbacks: number;
};

export type Usage = Record<string, ProviderUsage>;

export type Blocked = "disabled" | "no_key" | "invalid_key" | "cooldown" | "rpm" | "daily" | "monthly" | "no_vision" | "privacy";

export type Outcome = "ok" | "fallback_cooldown" | "fallback_invalid" | "fallback_skip" | "cancelled";

const RPM_WINDOW_MS = 60_000;

function freshUsage(): ProviderUsage {
  return { cooldownUntil: 0, failStreak: 0, day: "", dayCount: 0, month: "", monthCount: 0, recent: [], fallbacksDay: "", fallbacks: 0 };
}

// Local YYYY-MM-DD, except Cloudflare which resets at 00:00 UTC.
export function dayKey(id: string, now: number): string {
  const d = new Date(now);
  const [y, m, day] = id === "cloudflare" ? [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()] : [d.getFullYear(), d.getMonth(), d.getDate()];
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// Local YYYY-MM (same for every provider; months reset on the 1st regardless of timezone quirks per provider).
export function monthKey(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function startOfNextDay(id: string, now: number): number {
  const d = new Date(now);
  if (id === "cloudflare") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

function startOfNextMonth(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
}

export function stateOf(
  p: ProviderView,
  u: Usage,
  now: number,
  invalid: Set<string>,
  needsVision?: boolean,
  privacyGuard?: boolean,
): { ok: true } | { ok: false; blocked: Blocked; until: number | null } {
  if (!p.enabled) return { ok: false, blocked: "disabled", until: null };
  if (!p.has_key) return { ok: false, blocked: "no_key", until: null };
  if (invalid.has(p.id)) return { ok: false, blocked: "invalid_key", until: null };
  if (needsVision && !p.vision_model) return { ok: false, blocked: "no_vision", until: null };
  if (privacyGuard && p.trains_on_data) return { ok: false, blocked: "privacy", until: null };

  const pu = u[p.id] ?? freshUsage();
  if (now < pu.cooldownUntil) return { ok: false, blocked: "cooldown", until: pu.cooldownUntil };

  if (p.rpm !== null) {
    const recentInWindow = pu.recent.filter((t) => t > now - RPM_WINDOW_MS);
    if (recentInWindow.length >= p.rpm) {
      return { ok: false, blocked: "rpm", until: Math.min(...recentInWindow) + RPM_WINDOW_MS };
    }
  }

  const dk = dayKey(p.id, now);
  const dayCount = pu.day === dk ? pu.dayCount : 0; // a stale day key counts as 0
  if (p.daily !== null && dayCount >= p.daily) {
    return { ok: false, blocked: "daily", until: startOfNextDay(p.id, now) };
  }

  const mk = monthKey(now);
  const monthCount = pu.month === mk ? pu.monthCount : 0; // a stale month key counts as 0
  if (p.monthly !== null && monthCount >= p.monthly) {
    return { ok: false, blocked: "monthly", until: startOfNextMonth(now) };
  }

  return { ok: true };
}

export type SlotChoice = { provider: ProviderView; keyIndex: number; model: string };

export function keyCount(p: ProviderView): number {
  if (typeof p.key_count === "number") return p.key_count;
  return p.has_key ? 1 : 0;
}

export function budgetKey(providerId: string, keyIndex: number): string {
  return `${providerId}#key${keyIndex}`;
}

export function slotKey(providerId: string, keyIndex: number, model: string): string {
  return `${providerId}#key${keyIndex}#${model}`;
}

export function modelKey(providerId: string, model: string): string {
  return `${providerId}#model#${model}`;
}

// Selected model first, then the provider's other free models. Vision requests stay on the image model.
export function modelsToTry(p: ProviderView, needsVision?: boolean): string[] {
  if (needsVision) return p.vision_model ? [p.vision_model] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const model of [p.model, ...(p.free_models ?? [])]) {
    const trimmed = model.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.length > 0 ? out : [p.model];
}

function bucket(u: Usage, id: string): ProviderUsage {
  return u[id] ?? freshUsage();
}

// Limits are counted per key. A 429 cools one key+model; a 5xx cools the whole provider; a 404 cools that model.
export function slotState(
  p: ProviderView,
  u: Usage,
  now: number,
  invalid: Set<string>,
  keyIndex: number,
  model: string,
  needsVision?: boolean,
  privacyGuard?: boolean,
): { ok: true } | { ok: false; blocked: Blocked; until: number | null } {
  if (invalid.has(p.id) || invalid.has(budgetKey(p.id, keyIndex))) return { ok: false, blocked: "invalid_key", until: null };
  const structural = stateOf({ ...p, rpm: null, daily: null, monthly: null }, {}, now, new Set(), needsVision, privacyGuard);
  if (!structural.ok) return structural;

  const providerUsage = bucket(u, p.id);
  if (now < providerUsage.cooldownUntil) return { ok: false, blocked: "cooldown", until: providerUsage.cooldownUntil };
  const modelUsage = bucket(u, modelKey(p.id, model));
  if (now < modelUsage.cooldownUntil) return { ok: false, blocked: "cooldown", until: modelUsage.cooldownUntil };
  const one = bucket(u, slotKey(p.id, keyIndex, model));
  if (now < one.cooldownUntil) return { ok: false, blocked: "cooldown", until: one.cooldownUntil };

  const pu = bucket(u, budgetKey(p.id, keyIndex));
  if (p.rpm !== null) {
    const recentInWindow = pu.recent.filter((t) => t > now - RPM_WINDOW_MS);
    if (recentInWindow.length >= p.rpm) {
      return { ok: false, blocked: "rpm", until: Math.min(...recentInWindow) + RPM_WINDOW_MS };
    }
  }
  const dk = dayKey(p.id, now);
  const dayCount = pu.day === dk ? pu.dayCount : 0;
  if (p.daily !== null && dayCount >= p.daily) return { ok: false, blocked: "daily", until: startOfNextDay(p.id, now) };
  const mk = monthKey(now);
  const monthCount = pu.month === mk ? pu.monthCount : 0;
  if (p.monthly !== null && monthCount >= p.monthly) return { ok: false, blocked: "monthly", until: startOfNextMonth(now) };
  return { ok: true };
}

export function pick(
  providers: ProviderView[],
  u: Usage,
  now: number,
  opts: { invalid: Set<string>; tried: Set<string>; pinned?: string | null; needsVision?: boolean; privacyGuard?: boolean },
): SlotChoice | { provider: null; until: number | null } {
  // tried applies to a pinned provider too, so an error without a cooldown (e.g. 400) can't loop forever.
  // A provider id in `tried` skips every key and model; a slot id skips just that pair.
  const candidates = providers.filter((p) => (opts.pinned ? p.id === opts.pinned : true) && !opts.tried.has(p.id));

  let until: number | null = null;
  const note = (state: { ok: false; blocked: Blocked; until: number | null }) => {
    if (state.until !== null && (until === null || state.until < until)) until = state.until;
  };
  for (const p of candidates) {
    const models = modelsToTry(p, opts.needsVision);
    const keys = keyCount(p);
    if (keys === 0 || models.length === 0) {
      const state = stateOf(p, u, now, opts.invalid, opts.needsVision, opts.privacyGuard);
      if (!state.ok) note(state);
      continue;
    }
    // Preferred model across every key, then the next free model. A rate limit on one pair does not cool the rest.
    for (const model of models) {
      for (let keyIndex = 0; keyIndex < keys; keyIndex++) {
        if (opts.tried.has(slotKey(p.id, keyIndex, model)) || opts.tried.has(budgetKey(p.id, keyIndex))) continue;
        const state = slotState(p, u, now, opts.invalid, keyIndex, model, opts.needsVision, opts.privacyGuard);
        if (state.ok) return { provider: p, keyIndex, model };
        note(state);
      }
    }
  }
  return { provider: null, until };
}

// What the router panel shows: ready when any key and free model can still take a request.
export function chainState(
  p: ProviderView,
  u: Usage,
  now: number,
  invalid: Set<string>,
  needsVision?: boolean,
  privacyGuard?: boolean,
): { ok: true } | { ok: false; blocked: Blocked; until: number | null } {
  const choice = pick([p], u, now, { invalid, tried: new Set(), needsVision, privacyGuard });
  if (choice.provider) return { ok: true };
  const models = modelsToTry(p, needsVision);
  const keys = keyCount(p);
  if (keys === 0 || models.length === 0) return stateOf(p, u, now, invalid, needsVision, privacyGuard);
  let best: { ok: false; blocked: Blocked; until: number | null } | null = null;
  for (const model of models) {
    for (let keyIndex = 0; keyIndex < keys; keyIndex++) {
      const state = slotState(p, u, now, invalid, keyIndex, model, needsVision, privacyGuard);
      if (state.ok) return state;
      if (!best || (state.until !== null && (best.until === null || state.until < best.until))) best = state;
    }
  }
  return best ?? { ok: false, blocked: "cooldown", until: choice.until };
}

// Used by the router panels to decide whether to show the privacy tooltip on an otherwise-blocked provider.
export function isPrivacyBlocked(p: ProviderView, u: Usage, now: number, invalid: Set<string>, privacyGuard: boolean): boolean {
  const s = stateOf(p, u, now, invalid, undefined, privacyGuard);
  return !s.ok && s.blocked === "privacy";
}

export function recordSend(u: Usage, id: string, now: number): Usage {
  const pu = u[id] ?? freshUsage();
  // budget ids look like "cloudflare#key0"; the day boundary still belongs to the provider
  const dk = dayKey(id.split("#")[0], now);
  const mk = monthKey(now);
  const recent = [...pu.recent.filter((t) => t > now - RPM_WINDOW_MS), now];
  return {
    ...u,
    [id]: {
      ...pu,
      day: dk,
      dayCount: (pu.day === dk ? pu.dayCount : 0) + 1,
      month: mk,
      monthCount: (pu.month === mk ? pu.monthCount : 0) + 1,
      recent,
    },
  };
}

export function classify(status: number): Outcome {
  if (status >= 200 && status < 300) return "ok";
  if (status === 499) return "cancelled";
  if (status === 401 || status === 402 || status === 403) return "fallback_invalid";
  if (status === 429 || status === 404 || status === 0 || (status >= 500 && status < 600)) return "fallback_cooldown";
  return "fallback_skip";
}

export function recordResult(u: Usage, id: string, status: number, retryAfterS: number | null, now: number): Usage {
  const pu = u[id] ?? freshUsage();
  const outcome = classify(status);
  if (outcome === "ok") return { ...u, [id]: { ...pu, failStreak: 0 } };
  if (outcome !== "fallback_cooldown") return u;
  const seconds = retryAfterS ?? Math.min(60 * 2 ** pu.failStreak, 600);
  return { ...u, [id]: { ...pu, cooldownUntil: now + seconds * 1000, failStreak: pu.failStreak + 1 } };
}

export function recordFallback(u: Usage, id: string, now: number): Usage {
  const pu = u[id] ?? freshUsage();
  const dk = dayKey(id, now);
  return { ...u, [id]: { ...pu, fallbacksDay: dk, fallbacks: (pu.fallbacksDay === dk ? pu.fallbacks : 0) + 1 } };
}
