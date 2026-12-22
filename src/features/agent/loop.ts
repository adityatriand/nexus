// The agent loop: send -> run any tool calls through the permission gate -> repeat until done.
import { diffLines } from "diff";
import type { Dispatch } from "react";
import type { ApprovalDecision } from "@/features/agent/ApprovalCard";
import { compact, stripOldImages } from "@/features/agent/compact";
import { protocolPrompt, toTextHistory } from "@/features/agent/textProtocol";
import { capResult, execRead, permissionOf, TOOLS, USE_SKILL_TOOL } from "@/features/agent/tools";
import { sendWithFallback, SYSTEM_PROMPT, toWireMessages, type SendMessage, type ToolCall } from "@/features/chat/send";
import type { Action } from "@/features/chat/store";
import type { Usage } from "@/features/router/router";
import type { ChatBody, ChatMessage, ContextFolder, ProjectInfo, ProviderView, SkillMeta, ToolCard } from "@/lib/tauri";
import { checkpointList, cmdRun, fsApply, fsEditPreview, fsWritePreview, permsSet, skillsRead } from "@/lib/tauri";

export const STEP_LIMIT = 25;
const MAX_TOKENS = 4096;

export type TurnFile = { path: string; added: number; removed: number; checkpoint_id?: number };
export type TurnCommand = { command: string; status: string };

export type LoopResult = (
  | { status: "done" }
  | { status: "cancelled" }
  | { status: "no_provider"; until: number | null }
  | { status: "step_limit" }
) & { editsApplied: boolean; files: TurnFile[]; commands: TurnCommand[] };

export function noProviderMessage(until: number | null, anyKey = false): string {
  // every keyed provider just failed (rate limits, errors): don't send the user off to add keys
  if (until === null) return anyKey ? "All providers are busy right now (rate limits or errors). Try again in a minute." : "Add a key in Providers";
  const d = new Date(until);
  return `No provider available until ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export const NO_VISION_MESSAGE = "No provider with an image model is available — add one in Settings › Providers";

export const PRIVACY_BLOCKED_MESSAGE =
  "All providers with a key may train on your data. Add a key for a provider that doesn't (Groq, Cloudflare, Z.ai) " +
  "or turn off the privacy guard in Settings › Privacy.";

// True when every provider with a key is blocked by the privacy guard, not by cooldowns or limits.
export function onlyPrivacyBlocked(providers: ProviderView[], privacyGuard: boolean): boolean {
  const withKey = providers.filter((p) => p.has_key);
  return privacyGuard && withKey.length > 0 && withKey.every((p) => p.trains_on_data);
}

export const AGENT_RULES = `You are Nexus, an autonomous coding agent working in a local project.
Use tools to inspect the project before making changes; don't invent paths or behavior you haven't read.
edit_file needs an exact, unique old_text, copied from a prior read_file result WITHOUT the line-number prefix.
Prefer small, targeted edits over rewriting whole files.
Be brief: no preamble and no recap of the request.
Each run_command starts a fresh shell in the project root: chain setup in the same command (e.g. "nvm use 22 && npm test"); a project .nvmrc is applied automatically.
Dev servers, watchers and other commands that never exit: run_command with background: true (never a trailing &), then check them with a separate command (e.g. curl).
When you finish, end with a short summary: what you changed (files), how you checked it (commands and their
result — say clearly if a check failed or could not run), and anything left to do. Never claim success if a
check failed.`;

export const PLAN_MODE_RULES =
  "PLAN MODE: investigate with read-only tools, then answer with a short numbered plan of the changes " +
  "(files + what). Do not edit or run commands.";

// Only names + descriptions go in the prompt; the model loads the full body with use_skill (S-4).
export function skillsPromptBlock(skills: SkillMeta[]): string {
  const listed = skills.filter((s) => s.enabled && !s.applied).slice(0, 40);
  if (listed.length === 0) return "";
  const lines = listed.map((s) => `- ${s.name} — ${s.description.slice(0, 100)}`);
  return ["Skills — call use_skill(name) when one fits the task:", ...lines].join("\n");
}

const CONTEXT_README_CAP = 1500;
const CONTEXT_SECTION_CAP = 5000;

// Context folders are read-only notes (e.g. grill-me docs) the agent should read before exploring the code.
export function contextFoldersPromptBlock(context: ContextFolder[]): string {
  const lines = context.map((f) => [`- ${f.path}`, f.tree, f.readme ? f.readme.slice(0, CONTEXT_README_CAP) : ""].filter(Boolean).join("\n"));
  const block = [
    "Context folders — read-only notes about this project. Read the relevant ones BEFORE exploring the code; use absolute paths with read_file/list_dir:",
    ...lines,
  ].join("\n");
  return block.length > CONTEXT_SECTION_CAP ? `${block.slice(0, CONTEXT_SECTION_CAP)}\n… (truncated)` : block;
}

function buildSystemPrompt(project: ProjectInfo, skills: SkillMeta[], planMode: boolean): string {
  const parts = [AGENT_RULES, `Project: ${project.name}`, `Repo map:\n${project.repo_map}`];
  if (project.rules) parts.push(`Project rules:\n${project.rules}`);
  if (project.context.length > 0) parts.push(contextFoldersPromptBlock(project.context));
  const skillBlock = skillsPromptBlock(skills);
  if (skillBlock) parts.push(skillBlock);
  if (planMode) parts.push(PLAN_MODE_RULES);
  return parts.join("\n\n");
}

// Keeps an assistant tool_calls message paired with its tool results; drops failed/cancelled turns and any
// tool message that answers no known call (an orphan, e.g. the UI-only check card, makes Gemini answer 400).
export function toSendMessages(history: ChatMessage[]): SendMessage[] {
  // a tool call left unanswered (Stop mid-turn) makes providers answer 400 forever, so drop it; this also repairs saved sessions
  const answered = new Set(history.filter((m) => m.role === "tool").map((m) => m.tool_call_id));
  const called = new Set(history.flatMap((m) => m.tool_calls?.map((tc) => tc.id) ?? []));
  return history
    .map((m) => {
      const calls = m.tool_calls?.filter((tc) => answered.has(tc.id));
      return { ...m, tool_calls: calls && calls.length > 0 ? calls : undefined };
    })
    .filter((m) => !m.done && !m.error && (m.content.trim() || (m.tool_calls?.length ?? 0) > 0 || m.role === "tool"))
    .filter((m) => m.role !== "tool" || (m.tool_call_id !== undefined && called.has(m.tool_call_id)))
    .map((m) => ({ role: m.role, content: m.content, images: m.images, tool_calls: m.tool_calls, tool_call_id: m.tool_call_id, reasoning: m.reasoning }));
}

// Dedupe key for a tool call: name + args with sorted keys, so argument key order never hides a repeat.
export function callKey(tc: ToolCall): string {
  try {
    const parsed = JSON.parse(tc.args) as Record<string, unknown>;
    const sorted = Object.keys(parsed)
      .sort()
      .reduce<Record<string, unknown>>((acc, k) => {
        acc[k] = parsed[k];
        return acc;
      }, {});
    return `${tc.name}:${JSON.stringify(sorted)}`;
  } catch {
    return `${tc.name}:${tc.args}`;
  }
}

function buildDiff(before: string, after: string): { text: string; added: number; removed: number } {
  let added = 0;
  let removed = 0;
  const lines: string[] = [];
  for (const part of diffLines(before, after)) {
    const prefix = part.added ? "+" : part.removed ? "-" : " ";
    const partLines = part.value.replace(/\n$/, "").split("\n");
    if (part.added) added += partLines.length;
    if (part.removed) removed += partLines.length;
    for (const l of partLines) lines.push(`${prefix}${l}`);
  }
  // never let the user approve lines they can't see without saying so
  const text = lines.length > 400 ? [...lines.slice(0, 400), `… ${lines.length - 400} more lines not shown`].join("\n") : lines.join("\n");
  return { text, added, removed };
}

function appendToolMessage(dispatch: Dispatch<Action>, id: string, toolCallId: string, content: string, tool?: ToolCard) {
  dispatch({ type: "append", message: { id, role: "tool", content, tool_call_id: toolCallId, created_at: Date.now(), tool } });
}

function patchMessage(dispatch: Dispatch<Action>, id: string, patch: Partial<ChatMessage>) {
  dispatch({ type: "patch", id, patch });
}

export type RunAgentOpts = {
  dispatch: Dispatch<Action>;
  providers: ProviderView[];
  usage: Usage;
  invalid: Set<string>;
  pinned: string | null;
  privacyGuard: boolean;
  project: ProjectInfo | null;
  history: ChatMessage[];
  skills: SkillMeta[];
  applied?: string;
  sessionGrants: { editsAllowed: boolean };
  commandAllowlist: string[];
  sessionId: string;
  planMode?: boolean;
  onRequestId: (id: string | null) => void;
  onStreamingId: (id: string | null) => void;
  onSwitch: (sw: { from: string; reason: string; to?: string }) => void;
  // one line describing what the loop is doing right now, for the "Working · step N · …" status line
  onStatus: (action: string) => void;
  onUsage: (usage: Usage) => void;
  onActiveProvider: (id: string) => void;
  onAllowlistChange: (list: string[]) => void;
  onPersist: () => Promise<void>;
  requestApproval: (toolCallId: string, tool: ToolCard) => Promise<ApprovalDecision>;
  isCancelled: () => boolean;
};

// text-mode providers signal an unparseable <tool> block this way; there is no real tool to run
const PARSE_ERROR_TOOL = "__parse_error__";

type TurnTracker = {
  applied: boolean;
  files: TurnFile[];
  commands: TurnCommand[];
  // identical tool calls run this turn (A-3): key -> how many times, and the last result, to short-circuit repeats
  seen: Map<string, { count: number; result: string }>;
  repeats: number;
};

async function runTool(tc: ToolCall, opts: RunAgentOpts, turn: TurnTracker): Promise<string> {
  const msgId = crypto.randomUUID();
  if (tc.name === PARSE_ERROR_TOOL) {
    const text = `tool call could not be parsed: ${tc.args}`;
    appendToolMessage(opts.dispatch, msgId, tc.id, text);
    return text;
  }

  let args: Record<string, unknown> = {};
  try {
    args = tc.args.trim() ? JSON.parse(tc.args) : {};
  } catch (e) {
    const text = `invalid JSON arguments: ${(e as Error).message}`;
    appendToolMessage(opts.dispatch, msgId, tc.id, text);
    return text;
  }

  const permission = permissionOf(tc.name);
  if (permission === null) {
    const text = "unknown tool; available: read_file, list_dir, search, edit_file, write_file, run_command, use_skill";
    appendToolMessage(opts.dispatch, msgId, tc.id, text);
    return text;
  }

  if (permission === "skill") {
    const name = String(args.name ?? "");
    opts.onStatus(`loading skill ${name}`);
    const match = opts.skills.find((s) => s.name === name);
    let text: string;
    if (!match) {
      text = `unknown skill; available: ${opts.skills.map((s) => s.name).join(", ") || "(none)"}`;
    } else {
      try {
        text = capResult(await skillsRead(match.id));
      } catch (e) {
        text = String(e);
      }
    }
    appendToolMessage(opts.dispatch, msgId, tc.id, text, {
      name: tc.name,
      args: tc.args,
      permission,
      status: "auto",
      summary: match ? `loaded skill ${match.name}` : "unknown skill",
    });
    return text;
  }

  if (permission === "read") {
    const subject = tc.name === "search" ? String(args.pattern ?? "") : String(args.path ?? "");
    const verb = tc.name === "search" ? "searching" : tc.name === "list_dir" ? "listing" : "reading";
    opts.onStatus(`${verb} ${subject}`);
    let text: string;
    try {
      text = await execRead(tc.name, args);
    } catch (e) {
      text = String(e);
    }
    appendToolMessage(opts.dispatch, msgId, tc.id, text, {
      name: tc.name,
      args: tc.args,
      permission,
      status: "auto",
      summary: "auto-allowed (read)",
    });
    return text;
  }

  if (permission === "edit") return runEdit(tc, args, msgId, opts, turn);
  return runCommand(tc, args, msgId, opts, turn);
}

async function runEdit(tc: ToolCall, args: Record<string, unknown>, msgId: string, opts: RunAgentOpts, turn: TurnTracker): Promise<string> {
  let preview;
  try {
    preview =
      tc.name === "write_file"
        ? await fsWritePreview(args.path as string, args.content as string)
        : await fsEditPreview(args.path as string, args.old_text as string, args.new_text as string);
  } catch (e) {
    const text = String(e);
    appendToolMessage(opts.dispatch, msgId, tc.id, text);
    return text;
  }

  const { text: diffText, added, removed } = buildDiff(preview.before, preview.after);
  const card: ToolCard = {
    name: tc.name,
    args: tc.args,
    permission: "edit",
    status: "pending",
    summary: `${preview.path} +${added} −${removed}`,
    diff: diffText,
  };
  appendToolMessage(opts.dispatch, msgId, tc.id, "", card);

  const apply = async (): Promise<string> => {
    if (opts.isCancelled()) {
      const text = "edit not applied: stopped by the user";
      // keep card.summary ("<path> +N −N") so the finished card still shows which file this was
      patchMessage(opts.dispatch, msgId, { content: text, tool: { ...card, status: "denied" } });
      return text;
    }
    opts.onStatus(`editing ${preview.path}`);
    try {
      await fsApply(opts.sessionId, preview.path, preview.after, preview.before_hash);
    } catch (e) {
      // e.g. the file changed after the preview: tell the model instead of crashing the loop
      const text = `edit not applied: ${String(e)}`;
      patchMessage(opts.dispatch, msgId, { content: text, tool: { ...card, status: "failed" } });
      return text;
    }
    turn.applied = true;
    // newest checkpoint for this path is the one this edit just created; it's how the Undo button finds it
    let checkpointId: number | undefined;
    try {
      const checkpoints = await checkpointList(opts.sessionId);
      const forPath = checkpoints.filter((c) => c.path === preview.path);
      checkpointId = forPath.length > 0 ? Math.max(...forPath.map((c) => c.id)) : undefined;
    } catch {
      checkpointId = undefined;
    }
    turn.files.push({ path: preview.path, added, removed, checkpoint_id: checkpointId });
    const text = `applied: +${added} −${removed} lines`;
    patchMessage(opts.dispatch, msgId, { content: text, tool: { ...card, status: "applied", checkpoint_id: checkpointId } });
    return text;
  };

  if (opts.sessionGrants.editsAllowed) return apply();

  opts.onStatus("waiting for your approval");
  const decision = await opts.requestApproval(tc.id, card);
  if (decision.action === "deny") {
    const text = `User denied this edit.${decision.note ? ` Note: ${decision.note}` : ""}`;
    patchMessage(opts.dispatch, msgId, { content: text, tool: { ...card, status: "denied" } });
    return text;
  }
  if (decision.action === "allow_session") opts.sessionGrants.editsAllowed = true;
  return apply();
}

async function runCommand(tc: ToolCall, args: Record<string, unknown>, msgId: string, opts: RunAgentOpts, turn: TurnTracker): Promise<string> {
  const command = String(args.command ?? "");
  const allowed = opts.commandAllowlist.includes(command);
  const card: ToolCard = { name: "run_command", args: tc.args, permission: "command", status: allowed ? "auto" : "pending", summary: command };
  appendToolMessage(opts.dispatch, msgId, tc.id, "", card);

  if (!allowed) {
    opts.onStatus("waiting for your approval");
    const decision = await opts.requestApproval(tc.id, card);
    if (decision.action === "deny") {
      const text = `User denied this command.${decision.note ? ` Note: ${decision.note}` : ""}`;
      patchMessage(opts.dispatch, msgId, { content: text, tool: { ...card, status: "denied" } });
      return text;
    }
    if (decision.action === "always_allow") {
      opts.commandAllowlist.push(command);
      try {
        await permsSet(opts.commandAllowlist);
      } catch {
        // still run this one even if persisting the allowlist failed
      }
      opts.onAllowlistChange(opts.commandAllowlist);
    }
  }

  // Allow then Stop: nothing has started yet, so there is no request to cancel
  if (opts.isCancelled()) {
    const text = "command not run: stopped by the user";
    patchMessage(opts.dispatch, msgId, { content: text, tool: { ...card, status: "denied" } });
    return text;
  }
  opts.onStatus(`running ${command}`);
  patchMessage(opts.dispatch, msgId, { tool: { ...card, status: "ran" } });
  const requestId = crypto.randomUUID();
  opts.onRequestId(requestId);
  let res;
  try {
    const background = args.background === true || args.background === "true";
    res = await cmdRun(
      requestId,
      command,
      undefined,
      (line) => {
        opts.dispatch({ type: "appendToolOutput", id: msgId, delta: `${line}\n` });
      },
      background,
    );
  } catch (e) {
    const text = `command failed to start: ${String(e)}`;
    turn.commands.push({ command, status: "failed to start" });
    patchMessage(opts.dispatch, msgId, { content: text, tool: { ...card, status: "failed" } });
    return text;
  } finally {
    opts.onRequestId(null);
  }

  const status = res.cancelled ? "cancelled" : res.timed_out ? "timed out" : res.running ? "running" : `exit ${res.code}`;
  turn.commands.push({ command, status });
  const note = res.running
    ? ` in background (pid ${res.pid}); stop it with: kill -- -${res.pid}`
    : res.timed_out
      ? " (killed; for a server or watcher, rerun with background: true)"
      : "";
  const text = capResult(`${status}${note}\n${res.tail}`);
  patchMessage(opts.dispatch, msgId, { content: text, tool: { ...card, status: "ran", summary: `${command} — ${status}`, output: res.tail } });
  return text;
}

function isGemini(p: ProviderView): boolean {
  return p.base_url.includes("generativelanguage.googleapis.com");
}

function isGroq(p: ProviderView): boolean {
  return p.id === "groq";
}

export async function runAgentLoop(opts: RunAgentOpts): Promise<LoopResult> {
  const { dispatch } = opts;
  const planMode = opts.planMode ?? false;
  const loadableSkills = opts.skills.filter((s) => s.enabled && !s.applied);
  const readOnlyTools = TOOLS.filter((t) => permissionOf(t.function.name) === "read");
  const tools = opts.project
    ? planMode
      ? loadableSkills.length > 0
        ? [...readOnlyTools, USE_SKILL_TOOL]
        : readOnlyTools
      : loadableSkills.length > 0
        ? [...TOOLS, USE_SKILL_TOOL]
        : TOOLS
    : undefined;
  const baseSystem = opts.project ? buildSystemPrompt(opts.project, loadableSkills, planMode) : SYSTEM_PROMPT;
  const activeSystem = opts.applied?.trim() ? `${baseSystem}\n\n${opts.applied.trim()}` : baseSystem;
  const apiMessagesAll: SendMessage[] = toSendMessages(opts.history);
  const apiMessages = stripOldImages(apiMessagesAll);
  let usage = opts.usage;
  // per-run bookkeeping for the "broken tool call twice" fallback (F-2/AC-8)
  const brokenCount = new Map<string, number>();
  const excluded = new Set<string>();
  // per-run bookkeeping so a provider error is shown once, and a provider failing repeatedly stops being retried
  const providerFailCount = new Map<string, number>();
  const shownSwitchNotes = new Set<string>();
  const needsVision = apiMessages.some((m) => (m.images?.length ?? 0) > 0);
  const turn: TurnTracker = { applied: false, files: [], commands: [], seen: new Map(), repeats: 0 };

  const buildBody = (provider: ProviderView): ChatBody => {
    const budget = Math.floor(provider.context_tokens * 0.7) - MAX_TOKENS;
    const model = needsVision ? (provider.vision_model ?? undefined) : undefined;
    if (provider.native_tools) {
      const full: SendMessage[] = [{ role: "system", content: activeSystem }, ...apiMessages];
      return {
        messages: toWireMessages(compact(full, budget, tools), { gemini: isGemini(provider), groq: isGroq(provider) }),
        max_tokens: MAX_TOKENS,
        ...(model ? { model } : {}),
        ...(tools && tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
      };
    }
    const system = tools && tools.length > 0 ? `${activeSystem}\n\n${protocolPrompt(tools)}` : activeSystem;
    const full: SendMessage[] = [{ role: "system", content: system }, ...toTextHistory(apiMessages)];
    return { messages: toWireMessages(compact(full, budget)), max_tokens: MAX_TOKENS, ...(model ? { model } : {}) };
  };

  for (let step = 0; step < STEP_LIMIT; step++) {
    if (opts.isCancelled()) return { status: "cancelled", editsApplied: turn.applied, files: turn.files, commands: turn.commands };

    opts.onStatus("thinking");
    const assistantId = crypto.randomUUID();
    dispatch({ type: "append", message: { id: assistantId, role: "assistant", content: "", created_at: Date.now() } });
    opts.onStreamingId(assistantId);

    let content = "";
    const switches: { from: string; reason: string; to?: string }[] = [];
    const requestId = crypto.randomUUID();
    opts.onRequestId(requestId);

    const result = await sendWithFallback({
      requestId,
      providers: opts.providers,
      usage,
      invalid: opts.invalid,
      pinned: opts.pinned,
      needsVision,
      privacyGuard: opts.privacyGuard,
      exclude: excluded,
      buildBody,
      onText: (delta) => {
        content += delta;
        dispatch({ type: "appendText", id: assistantId, delta });
      },
      onAttempt: (provider, model) => opts.onStatus(`thinking with ${provider.name} · ${model}`),
      onSwitch: (sw) => {
        content = "";
        const providerId = opts.providers.find((p) => p.name === sw.from)?.id;
        // rotating to another key or free model on the same provider is not a provider failure
        if (providerId && !sw.sameProvider && !excluded.has(providerId)) {
          const count = (providerFailCount.get(providerId) ?? 0) + 1;
          providerFailCount.set(providerId, count);
          if (/too large/i.test(sw.reason) || count >= 3) excluded.add(providerId);
        }
        const noteKey = `${sw.from}→${sw.to}`;
        if (!shownSwitchNotes.has(noteKey)) {
          shownSwitchNotes.add(noteKey);
          switches.push(sw);
          dispatch({ type: "addSwitch", id: assistantId, sw });
          opts.onSwitch(sw);
        }
      },
      onUsage: (u) => {
        usage = u;
        opts.onUsage(u);
      },
      isCancelled: opts.isCancelled,
    });

    opts.onRequestId(null);
    opts.onStreamingId(null);

    if (!result.ok) {
      const error = result.cancelled
        ? "Cancelled"
        : needsVision && !opts.providers.some((p) => p.vision_model !== null)
          ? NO_VISION_MESSAGE
          : onlyPrivacyBlocked(opts.providers, opts.privacyGuard)
            ? PRIVACY_BLOCKED_MESSAGE
            : noProviderMessage(result.until, opts.providers.some((p) => p.has_key && p.enabled));
      patchMessage(dispatch, assistantId, { error });
      await opts.onPersist();
      return result.cancelled
        ? { status: "cancelled", editsApplied: turn.applied, files: turn.files, commands: turn.commands }
        : { status: "no_provider", until: result.until, editsApplied: turn.applied, files: turn.files, commands: turn.commands };
    }

    patchMessage(dispatch, assistantId, {
      provider: result.provider,
      model: result.model,
      ttft_ms: result.ttftMs ?? undefined,
      switches: switches.length > 0 ? switches : undefined,
      tool_calls: result.toolCalls.length > 0 ? result.toolCalls : undefined,
      redacted: result.redacted > 0 ? result.redacted : undefined,
    });
    opts.onActiveProvider(result.provider);

    if (result.toolCalls.length === 0) {
      if (planMode) patchMessage(dispatch, assistantId, { plan: true });
      await opts.onPersist();
      return { status: "done", editsApplied: turn.applied, files: turn.files, commands: turn.commands };
    }

    apiMessages.push({ role: "assistant", content, tool_calls: result.toolCalls, reasoning: result.reasoning });
    for (const tc of result.toolCalls) {
      if (opts.isCancelled()) return { status: "cancelled", editsApplied: turn.applied, files: turn.files, commands: turn.commands };

      const key = callKey(tc);
      const prior = turn.seen.get(key);
      let resultText: string;
      if (prior && prior.count >= 2) {
        resultText = `Repeated call: you already ran ${tc.name} with these exact arguments ${prior.count} times this turn and nothing changed since. Do not call it again; use this result or finish with a summary.\n${prior.result}`;
        turn.repeats++;
        appendToolMessage(dispatch, crypto.randomUUID(), tc.id, resultText);
      } else {
        resultText = await runTool(tc, opts, turn);
        // an applied edit changes the project, so earlier repeat counts no longer describe "nothing changed since"
        if (resultText.startsWith("applied:")) turn.seen.clear();
        else turn.seen.set(key, { count: (prior?.count ?? 0) + 1, result: resultText });
      }
      apiMessages.push({ role: "tool", content: resultText, tool_call_id: tc.id });

      const brokenJson = tc.name === PARSE_ERROR_TOOL || resultText.startsWith("invalid JSON arguments:");
      if (brokenJson && !excluded.has(result.provider)) {
        const count = (brokenCount.get(result.provider) ?? 0) + 1;
        brokenCount.set(result.provider, count);
        if (count >= 2) {
          excluded.add(result.provider);
          const name = opts.providers.find((p) => p.id === result.provider)?.name ?? result.provider;
          const sw = { from: name, reason: "broken tool call twice" };
          dispatch({ type: "addSwitch", id: assistantId, sw });
          opts.onSwitch(sw);
        }
      }
    }

    if (turn.repeats >= 3) {
      dispatch({
        type: "append",
        message: { id: crypto.randomUUID(), role: "assistant", content: "", error: "Stopped: the model kept repeating the same tool call.", created_at: Date.now() },
      });
      await opts.onPersist();
      return { status: "step_limit", editsApplied: turn.applied, files: turn.files, commands: turn.commands };
    }
    await opts.onPersist();
  }

  dispatch({
    type: "append",
    message: { id: crypto.randomUUID(), role: "assistant", content: "", error: "Step limit reached.", created_at: Date.now() },
  });
  await opts.onPersist();
  return { status: "step_limit", editsApplied: turn.applied, files: turn.files, commands: turn.commands };
}
