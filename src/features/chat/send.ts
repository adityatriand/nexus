// The fallback loop: picks a provider, streams a chat, and walks the chain on failure.
import { accumulate, EMPTY_STATE, finish } from "@/features/agent/toolCalls";
import { deltaText } from "@/features/providers/deltaText";
import { classify, pick, recordFallback, recordResult, recordSend, type Usage } from "@/features/router/router";
import type { ProviderView } from "@/lib/tauri";
import { llmChat, routerLog, usageSave } from "@/lib/tauri";

const SYSTEM_PROMPT = "You are Nexus, a concise coding assistant. Use fenced code blocks with a language.";

export type SendMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: { id: string; name: string; args: string }[];
  tool_call_id?: string;
};

export type ToolCall = { id: string; name: string; args: string };

export type SendResult =
  | { ok: true; provider: string; model: string; ttftMs: number | null; toolCalls: ToolCall[] }
  | { ok: false; cancelled: true }
  | { ok: false; cancelled: false; until: number | null };

export async function sendWithFallback(opts: {
  requestId: string;
  providers: ProviderView[];
  usage: Usage;
  invalid: Set<string>;
  pinned: string | null;
  messages: SendMessage[];
  tools?: unknown[];
  onText: (delta: string) => void;
  onSwitch: (sw: { from: string; reason: string }) => void;
  onUsage: (usage: Usage) => void;
  isCancelled: () => boolean;
}): Promise<SendResult> {
  const { requestId, providers, invalid, pinned, onText, onSwitch, onUsage } = opts;
  let usage = opts.usage;
  const tried = new Set<string>();
  // callers that build their own system message (e.g. the agent loop) skip this default
  const hasSystem = opts.messages.length > 0 && opts.messages[0].role === "system";
  const withSystem = hasSystem ? opts.messages : [{ role: "system" as const, content: SYSTEM_PROMPT }, ...opts.messages];
  const messages = withSystem.map((m) => ({
    role: m.role,
    content: m.content,
    ...("tool_calls" in m && m.tool_calls
      ? { tool_calls: m.tool_calls.map((tc) => ({ id: tc.id, type: "function" as const, function: { name: tc.name, arguments: tc.args } })) }
      : {}),
    ...("tool_call_id" in m && m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
  }));
  const body = {
    messages,
    max_tokens: 2048,
    ...(opts.tools && opts.tools.length > 0 ? { tools: opts.tools, tool_choice: "auto" } : {}),
  };

  const saveUsage = async (next: Usage) => {
    usage = next;
    onUsage(usage);
    try {
      await usageSave(usage);
    } catch (e) {
      console.warn("usage_save failed", e);
    }
  };

  for (;;) {
    // Stop pressed between attempts has no live request to cancel, so check before starting the next one
    if (opts.isCancelled()) return { ok: false, cancelled: true };
    const now = Date.now();
    const choice = pick(providers, usage, now, { invalid, tried, pinned });
    if (choice.provider === null) return { ok: false, cancelled: false, until: choice.until };
    const provider = choice.provider;

    await saveUsage(recordSend(usage, provider.id, now));

    const start = performance.now();
    let firstTokenAt: number | null = null;
    let toolCallState = EMPTY_STATE;
    const res = await llmChat(requestId, provider.id, body, (event) => {
      if (event.event !== "chunk") return;
      if (firstTokenAt === null) firstTokenAt = performance.now();
      const text = deltaText(event.data.data);
      if (text) onText(text);
      toolCallState = accumulate(toolCallState, event.data.data);
    });

    const nowAfter = Date.now();
    const outcome = classify(res.status);

    if (outcome === "ok") {
      await saveUsage(recordResult(usage, provider.id, res.status, res.retry_after_s, nowAfter));
      return {
        ok: true,
        provider: provider.id,
        model: provider.model,
        ttftMs: firstTokenAt !== null ? firstTokenAt - start : null,
        toolCalls: finish(toolCallState),
      };
    }
    if (outcome === "cancelled") return { ok: false, cancelled: true };

    // partial text AND partial tool calls are dropped when the router switches providers
    await saveUsage(recordResult(usage, provider.id, res.status, res.retry_after_s, nowAfter));
    await saveUsage(recordFallback(usage, provider.id, nowAfter));
    if (outcome === "fallback_invalid") invalid.add(provider.id);
    tried.add(provider.id);

    const reason = (res.error ?? `HTTP ${res.status}`).slice(0, 120);
    try {
      await routerLog({ ts: nowAfter, from: provider.id, status: res.status, reason });
    } catch (e) {
      console.warn("router_log failed", e);
    }
    onSwitch({ from: provider.name, reason });
  }
}
