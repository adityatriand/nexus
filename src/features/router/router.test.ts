import { describe, expect, it } from "vitest";
import type { ProviderView } from "@/lib/tauri";
import { classify, dayKey, isPrivacyBlocked, monthKey, pick, recordFallback, recordResult, recordSend, slotKey, stateOf, type Usage } from "@/features/router/router";

function provider(overrides: Partial<ProviderView> & { id: string }): ProviderView {
  const model = overrides.model ?? "model-a";
  const hasKey = overrides.has_key ?? true;
  return {
    name: overrides.id,
    base_url: "https://example.com",
    enabled: true,
    has_key: hasKey,
    key_hint: null,
    key_count: overrides.key_count ?? (hasKey ? 1 : 0),
    key_hints: overrides.key_hints ?? [],
    key_accounts: overrides.key_accounts ?? [],
    model,
    free_models: overrides.free_models ?? [model],
    fallback_models: overrides.fallback_models ?? [],
    account_id: null,
    needs_account_id: false,
    rpm: null,
    daily: null,
    monthly: null,
    context_tokens: 8000,
    native_tools: false,
    note: "",
    vision_model: null,
    trains_on_data: false,
    privacy_note: "",
    key_guide: null,
    ...overrides,
  };
}

describe("pick", () => {
  it("walks providers in config order", () => {
    const providers = [provider({ id: "a" }), provider({ id: "b" })];
    const result = pick(providers, {}, 0, { invalid: new Set(), tried: new Set() });
    expect(result.provider?.id).toBe("a");
  });

  it("skips disabled and no-key providers", () => {
    const providers = [provider({ id: "a", enabled: false }), provider({ id: "b", has_key: false }), provider({ id: "c" })];
    const result = pick(providers, {}, 0, { invalid: new Set(), tried: new Set() });
    expect(result.provider?.id).toBe("c");
  });

  it("only considers the pinned provider", () => {
    const providers = [provider({ id: "a" }), provider({ id: "b" })];
    const result = pick(providers, {}, 0, { invalid: new Set(), tried: new Set(), pinned: "b" });
    expect(result.provider?.id).toBe("b");
  });

  it("returns the earliest until when every provider is blocked, null when none ever free up", () => {
    const now = 1000;
    const providers = [provider({ id: "a" }), provider({ id: "b" })];
    const usage: Usage = {
      a: { cooldownUntil: now + 5000, failStreak: 1, day: "", dayCount: 0, month: "", monthCount: 0, recent: [], fallbacksDay: "", fallbacks: 0 },
      b: { cooldownUntil: now + 2000, failStreak: 1, day: "", dayCount: 0, month: "", monthCount: 0, recent: [], fallbacksDay: "", fallbacks: 0 },
    };
    expect(pick(providers, usage, now, { invalid: new Set(), tried: new Set() })).toEqual({ provider: null, until: now + 2000 });

    const noKeys = [provider({ id: "a", has_key: false }), provider({ id: "b", enabled: false })];
    expect(pick(noKeys, {}, now, { invalid: new Set(), tried: new Set() })).toEqual({ provider: null, until: null });
  });
});

describe("stateOf cooldown", () => {
  it("cools down 60s by default, doubling on repeat failures, capped at 600s", () => {
    let usage: Usage = {};
    const now = 0;
    usage = recordResult(usage, "a", 500, null, now);
    expect(usage.a.cooldownUntil).toBe(60_000);
    usage = recordResult(usage, "a", 500, null, usage.a.cooldownUntil);
    expect(usage.a.cooldownUntil - 60_000).toBe(120_000);
    // failStreak 5 -> 60*2^5=1920s, capped at 600s
    for (let i = 0; i < 4; i++) usage = recordResult(usage, "a", 500, null, usage.a.cooldownUntil);
    const before = usage.a.cooldownUntil;
    usage = recordResult(usage, "a", 500, null, before);
    expect(usage.a.cooldownUntil - before).toBe(600_000);
  });

  it("uses Retry-After seconds when given", () => {
    const usage = recordResult({}, "a", 429, 30, 0);
    expect(usage.a.cooldownUntil).toBe(30_000);
  });

  it("blocks pick until cooldownUntil, then frees it", () => {
    const providers = [provider({ id: "a" })];
    const usage = recordResult({}, "a", 500, 10, 0);
    expect(stateOf(providers[0], usage, 5000, new Set())).toEqual({ ok: false, blocked: "cooldown", until: 10_000 });
    expect(stateOf(providers[0], usage, 10_000, new Set())).toEqual({ ok: true });
  });
});

describe("rpm window", () => {
  it("blocks once rpm sends happened in the last 60s", () => {
    const p = provider({ id: "a", rpm: 2 });
    let usage: Usage = {};
    usage = recordSend(usage, "a", 0);
    usage = recordSend(usage, "a", 1000);
    expect(stateOf(p, usage, 2000, new Set())).toMatchObject({ ok: false, blocked: "rpm" });
    expect(stateOf(p, usage, 61_000, new Set())).toEqual({ ok: true });
  });
});

describe("daily and monthly limits", () => {
  it("blocks at the daily limit and rolls over on a new day", () => {
    const p = provider({ id: "a", daily: 1 });
    const day1 = new Date(2026, 0, 1, 10).getTime();
    let usage: Usage = recordSend({}, "a", day1);
    expect(stateOf(p, usage, day1 + 1000, new Set())).toMatchObject({ ok: false, blocked: "daily" });
    const day2 = new Date(2026, 0, 2, 10).getTime();
    expect(stateOf(p, usage, day2, new Set())).toEqual({ ok: true }); // stale day key counts as 0
    usage = recordSend(usage, "a", day2);
    expect(usage.a.dayCount).toBe(1);
  });

  it("enforces a monthly cap like Cohere's 1000/month", () => {
    const p = provider({ id: "cohere", monthly: 1000 });
    const usage: Usage = {
      cohere: { cooldownUntil: 0, failStreak: 0, day: "", dayCount: 0, month: monthKey(0), monthCount: 1000, recent: [], fallbacksDay: "", fallbacks: 0 },
    };
    expect(stateOf(p, usage, 0, new Set())).toMatchObject({ ok: false, blocked: "monthly" });
  });

  it("Cloudflare's day key uses UTC, other providers use local time", () => {
    const utcMidnight = Date.UTC(2026, 0, 1, 0, 30); // 00:30 UTC
    expect(dayKey("cloudflare", utcMidnight)).toBe("2026-01-01");
    const local = new Date(2026, 0, 1, 0, 30).getTime();
    expect(dayKey("groq", local)).toBe("2026-01-01");
  });
});

describe("classify", () => {
  it.each([
    [200, "ok"],
    [204, "ok"],
    [499, "cancelled"],
    [401, "fallback_invalid"],
    [402, "fallback_invalid"],
    [403, "fallback_invalid"],
    [429, "fallback_cooldown"],
    [404, "fallback_cooldown"],
    [0, "fallback_cooldown"],
    [500, "fallback_cooldown"],
    [503, "fallback_cooldown"],
    [400, "fallback_skip"],
    [422, "fallback_skip"],
  ])("classifies %i as %s", (status, outcome) => {
    expect(classify(status)).toBe(outcome);
  });
});

describe("recordFallback", () => {
  it("counts fallbacks per day on the failing provider", () => {
    const day1 = new Date(2026, 0, 1, 10).getTime();
    let usage: Usage = recordFallback({}, "a", day1);
    usage = recordFallback(usage, "a", day1 + 1000);
    expect(usage.a.fallbacks).toBe(2);
    const day2 = new Date(2026, 0, 2, 10).getTime();
    usage = recordFallback(usage, "a", day2);
    expect(usage.a.fallbacks).toBe(1);
  });
});

describe("pinned + tried", () => {
  it("does not return a pinned provider that was already tried", () => {
    const p = provider({ id: "groq", name: "Groq", base_url: "", model: "m", context_tokens: 1, native_tools: true });
    const r = pick([p], {}, Date.now(), { invalid: new Set(), tried: new Set(["groq"]), pinned: "groq" });
    expect(r.provider).toBeNull();
  });
});

describe("privacyGuard", () => {
  it("blocks a provider that trains on data only when the guard is on, never puts it on cooldown", () => {
    const trains = provider({ id: "a", trains_on_data: true });
    expect(stateOf(trains, {}, 0, new Set(), undefined, true)).toEqual({ ok: false, blocked: "privacy", until: null });
    expect(stateOf(trains, {}, 0, new Set(), undefined, false)).toEqual({ ok: true });
    expect(isPrivacyBlocked(trains, {}, 0, new Set(), true)).toBe(true);
  });

  it("skips a privacy-blocked provider in pick and falls through to one that doesn't train", () => {
    const providers = [provider({ id: "a", trains_on_data: true }), provider({ id: "b", trains_on_data: false })];
    const result = pick(providers, {}, 0, { invalid: new Set(), tried: new Set(), privacyGuard: true });
    expect(result.provider?.id).toBe("b");
  });
});

describe("needsVision", () => {
  it("blocks a provider with no vision_model, and allows one that has it", () => {
    const noVision = provider({ id: "a" });
    const withVision = provider({ id: "b", vision_model: "vision-model" });
    expect(stateOf(noVision, {}, 0, new Set(), true)).toEqual({ ok: false, blocked: "no_vision", until: null });
    expect(stateOf(withVision, {}, 0, new Set(), true)).toEqual({ ok: true });

    const result = pick([noVision, withVision], {}, 0, { invalid: new Set(), tried: new Set(), needsVision: true });
    expect(result.provider?.id).toBe("b");
    if (result.provider) expect(result.model).toBe("vision-model");
  });
});

describe("keys and free models", () => {
  it("uses the next key of the same model before leaving the provider", () => {
    const groq = provider({ id: "groq", model: "m", key_count: 2, free_models: ["m"] });
    const gemini = provider({ id: "gemini", model: "g" });
    const usage = recordResult({}, slotKey("groq", 0, "m"), 429, 30, 0);
    const result = pick([groq, gemini], usage, 0, { invalid: new Set(), tried: new Set() });
    expect(result.provider?.id).toBe("groq");
    if (result.provider) {
      expect(result.keyIndex).toBe(1);
      expect(result.model).toBe("m");
    }
  });

  it("tries the next free model once every key is cooling on the first", () => {
    const zai = provider({ id: "zai", model: "glm-4.7-flash", key_count: 2, free_models: ["glm-4.7-flash", "glm-4.5-flash"] });
    let usage = recordResult({}, slotKey("zai", 0, "glm-4.7-flash"), 429, 60, 0);
    usage = recordResult(usage, slotKey("zai", 1, "glm-4.7-flash"), 429, 60, 0);
    const result = pick([zai], usage, 0, { invalid: new Set(), tried: new Set() });
    expect(result.provider?.id).toBe("zai");
    if (result.provider) {
      expect(result.model).toBe("glm-4.5-flash");
      expect(result.keyIndex).toBe(0);
    }
  });

  it("a 5xx cooldown blocks every key and model on that provider", () => {
    const groq = provider({ id: "groq", model: "a", key_count: 2, free_models: ["a", "b"] });
    const usage = recordResult({}, "groq", 500, 10, 0);
    expect(pick([groq], usage, 0, { invalid: new Set(), tried: new Set() }).provider).toBeNull();
  });

  it("an invalid key does not block the provider's other keys", () => {
    const groq = provider({ id: "groq", key_count: 2 });
    const result = pick([groq], {}, 0, { invalid: new Set(["groq#key0"]), tried: new Set() });
    expect(result.provider?.id).toBe("groq");
    if (result.provider) expect(result.keyIndex).toBe(1);
  });
});
