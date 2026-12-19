// The fallback loop: picks a provider, builds that provider's body, streams a chat, and walks the chain on failure.
import { parseToolBlock } from "@/features/agent/textProtocol";
import { accumulate, EMPTY_STATE, finish } from "@/features/agent/toolCalls";
import { humanizeProviderError } from "@/features/chat/providerError";
import { deltaText, finishReason, reasoningDelta } from "@/features/providers/deltaText";
import { budgetKey, classify, pick, recordFallback, recordResult, recordSend, slotKey, modelKey, type Usage } from "@/features/router/router";
import type { ChatBody, ChatBodyMessage, ContentPart, ProviderView } from "@/lib/tauri";
import { llmChat, routerLog, usageSave } from "@/lib/tauri";

export const SYSTEM_PROMPT =
  "You are Nexus, a concise coding assistant. Use fenced code blocks with a language. " +
  "No project folder is open, so you cannot see the user's files. If the user asks about a repository, folder or " +
  "file, do not guess or describe a 'typical' project — tell them to open it with 'Open project' (or paste the " +
  "folder path) so you can read it.";

export type SendMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: string[];
  tool_calls?: { id: string; name: string; args: string; signature?: string }[];
  tool_call_id?: string;
  reasoning?: string;
};

export type ToolCall = { id: string; name: string; args: string };

export type SendResult =
  | { ok: true; provider: string; model: string; ttftMs: number | null; toolCalls: ToolCall[]; redacted: number; reasoning?: string }
  | { ok: false; cancelled: true }
  | { ok: false; cancelled: false; until: number | null };

// A message with images is sent as OpenAI content parts (text first, then one image_url per image).
function wireContent(m: SendMessage): string | ContentPart[] {
  if (!m.images || m.images.length === 0) return m.content;
  const parts: ContentPart[] = [{ type: "text", text: m.content }, ...m.images.map((url) => ({ type: "image_url" as const, image_url: { url } }))];
  return parts;
}

// Wire-format a stored (native-shape) message list for llm_chat, regardless of which mode built it.
// Gemini 3 rejects earlier tool calls without a thought_signature (400); calls made by other providers get
// Google's documented placeholder so a conversation can fall back to Gemini mid-task.
const GEMINI_PLACEHOLDER_SIGNATURE = "skip_thought_signature_validator";

export function toWireMessages(messages: SendMessage[], opts: { gemini?: boolean; groq?: boolean } = {}): ChatBodyMessage[] {
  return messages.map((m) => ({
    role: m.role,
    content: wireContent(m),
    // gpt-oss's reasoning needs to go back to Groq for it to keep reasoning well; other providers never see it
    ...(opts.groq && m.role === "assistant" && m.reasoning ? { reasoning: m.reasoning } : {}),
    ...("tool_calls" in m && m.tool_calls
      ? {
          tool_calls: m.tool_calls.map((tc) => ({
            id: tc.id,
            type: "function" as const,
            function: { name: tc.name, arguments: tc.args },
            ...(opts.gemini ? { extra_content: { google: { thought_signature: tc.signature ?? GEMINI_PLACEHOLDER_SIGNATURE } } } : {}),
          })),
        }
      : {}),
    ...("tool_call_id" in m && m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
  }));
}

export async function sendWithFallback(opts: {
  requestId: string;
  providers: ProviderView[];
  usage: Usage;
  invalid: Set<string>;
  pinned: string | null;
  needsVision?: boolean;
  privacyGuard: boolean;
  exclude?: Set<string>;
  buildBody: (provider: ProviderView) => ChatBody;
  onText: (delta: string) => void;
  onSwitch: (sw: { from: string; reason: string; to: string; sameProvider: boolean }) => void;
  onAttempt?: (provider: ProviderView, model: string) => void;
  onUsage: (usage: Usage) => void;
  isCancelled: () => boolean;
}): Promise<SendResult> {
  const { requestId, providers, invalid, pinned, buildBody, onText, onSwitch, onUsage } = opts;
  let usage = opts.usage;
  const tried = new Set<string>(opts.exclude ?? []);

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
    const choice = pick(providers, usage, now, { invalid, tried, pinned, needsVision: opts.needsVision, privacyGuard: opts.privacyGuard });
    if (choice.provider === null) return { ok: false, cancelled: false, until: choice.until };
    const provider = choice.provider;
    const { keyIndex, model } = choice;
    opts.onAttempt?.(provider, model);

    await saveUsage(recordSend(usage, provider.id, now));
    await saveUsage(recordSend(usage, budgetKey(provider.id, keyIndex), now));

    const body = buildBody(provider);
    if (!opts.needsVision) body.model = model;
    const start = performance.now();
    const sentAt = Date.now();
    let firstTokenAt: number | null = null;
    let content = "";
    let reasoning = "";
    let toolCallState = EMPTY_STATE;
    let lastFinishReason: string | null = null;
    const res = await llmChat(requestId, provider.id, body, keyIndex, (event) => {
      if (event.event !== "chunk") return;
      if (firstTokenAt === null) firstTokenAt = performance.now();
      const text = deltaText(event.data.data);
      if (text) {
        content += text;
        // text-mode content (the raw tool tag included) is only shown once parsed, as `before`
        if (provider.native_tools) onText(text);
      }
      toolCallState = accumulate(toolCallState, event.data.data);
      reasoning += reasoningDelta(event.data.data);
      const reason = finishReason(event.data.data);
      if (reason) lastFinishReason = reason;
    });

    const nowAfter = Date.now();
    const outcome = classify(res.status);
    const ms = nowAfter - sentAt;
    const logAttempt = async (ok: boolean, reason?: string) => {
      try {
        await routerLog({ ts: nowAfter, provider: provider.id, status: res.status, ok, ms, ...(reason ? { reason } : {}) });
      } catch (e) {
        console.warn("router_log failed", e);
      }
    };

    // stale router state let a privacy-blocked provider through; Rust already refused it — skip silently, like a pick miss
    if (res.status === 451) {
      tried.add(provider.id);
      await logAttempt(false);
      continue;
    }

    if (outcome === "ok") {
      await saveUsage(recordResult(usage, provider.id, res.status, res.retry_after_s, nowAfter));
      let toolCalls: ToolCall[];
      let visible: string;
      if (provider.native_tools) {
        toolCalls = finish(toolCallState);
        visible = content;
      } else {
        const parsed = parseToolBlock(content);
        onText(parsed.before);
        toolCalls = parsed.call
          ? [{ id: `text-${crypto.randomUUID().slice(0, 8)}` /* unique: repeated ids across turns break native providers after a fallback */, name: parsed.call.name, args: parsed.call.args }]
          : parsed.error
            ? [{ id: `text-${crypto.randomUUID().slice(0, 8)}`, name: "__parse_error__", args: parsed.error }]
            : [];
        visible = parsed.before;
      }

      // "Done" with nothing to show and nothing to do (seen from Groq's gpt-oss): fall back instead of ending the turn silently
      if (!visible.trim() && toolCalls.length === 0 && !opts.isCancelled()) {
        const pair = slotKey(provider.id, keyIndex, model);
        tried.add(pair);
        await saveUsage(recordFallback(usage, provider.id, nowAfter));
        const reason = `empty reply${lastFinishReason ? ` (finish_reason ${lastFinishReason})` : ""}`;
        await logAttempt(false, reason);
        const next = pick(providers, usage, Date.now(), { invalid, tried, pinned, needsVision: opts.needsVision, privacyGuard: opts.privacyGuard });
        const sameProvider = next.provider?.id === provider.id;
        const to = !next.provider
          ? "no other provider"
          : !sameProvider
            ? next.provider.name
            : next.model !== model
              ? next.model
              : `${next.provider.name} key ${next.keyIndex + 1}`;
        onSwitch({ from: provider.name, reason, to, sameProvider });
        continue;
      }

      await logAttempt(true);
      return {
        ok: true,
        provider: provider.id,
        model: body.model ?? model,
        ttftMs: firstTokenAt !== null ? firstTokenAt - start : null,
        toolCalls,
        redacted: res.redacted,
        reasoning: reasoning || undefined,
      };
    }
    if (outcome === "cancelled") return { ok: false, cancelled: true };

    // A 429 cools this key+model only. A 404 cools the model. A 5xx or timeout cools the whole provider.
    const pair = slotKey(provider.id, keyIndex, model);
    if (outcome === "fallback_invalid") {
      invalid.add(budgetKey(provider.id, keyIndex));
      tried.add(pair);
    } else if (res.status === 404) {
      await saveUsage(recordResult(usage, modelKey(provider.id, model), res.status, res.retry_after_s, nowAfter));
      tried.add(pair);
    } else if (res.status === 429) {
      await saveUsage(recordResult(usage, pair, res.status, res.retry_after_s, nowAfter));
      tried.add(pair);
    } else if (outcome === "fallback_cooldown") {
      await saveUsage(recordResult(usage, provider.id, res.status, res.retry_after_s, nowAfter));
      tried.add(provider.id);
    } else {
      tried.add(pair);
    }
    await saveUsage(recordFallback(usage, provider.id, nowAfter));

    const reason = humanizeProviderError(res.status, res.error);
    await logAttempt(false, reason);
    const next = pick(providers, usage, Date.now(), { invalid, tried, pinned, needsVision: opts.needsVision, privacyGuard: opts.privacyGuard });
    const sameProvider = next.provider?.id === provider.id;
    const to = !next.provider
      ? "no other provider"
      : !sameProvider
        ? next.provider.name
        : next.model !== model
          ? next.model
          : `${next.provider.name} key ${next.keyIndex + 1}`;
    onSwitch({ from: provider.name, reason, to, sameProvider });
  }
}
