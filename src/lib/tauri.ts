import { Channel, invoke } from "@tauri-apps/api/core";

export type ProviderView = {
  id: string;
  name: string;
  base_url: string;
  enabled: boolean;
  has_key: boolean;
  key_hint: string | null;
  key_count: number;
  key_hints: string[];
  key_accounts: string[];
  model: string;
  free_models: string[];
  fallback_models: string[];
  account_id: string | null;
  needs_account_id: boolean;
  rpm: number | null;
  daily: number | null;
  monthly: number | null;
  context_tokens: number;
  native_tools: boolean;
  note: string;
  vision_model: string | null;
  trains_on_data: boolean;
  privacy_note: string;
  key_guide: string | null;
};

export type ConfigView = { providers: ProviderView[] };

export type ProviderPatch = {
  api_key?: string;
  add_key?: string;
  add_account_id?: string;
  remove_key?: number;
  clear_keys?: boolean;
  add_model?: string;
  remove_model?: string;
  enabled?: boolean;
  model?: string;
  account_id?: string;
  rpm?: number | null;
  daily?: number | null;
  monthly?: number | null;
  native_tools?: boolean;
  vision_model?: string | null;
  trains_on_data?: boolean;
};

export type TestResult = { ok: boolean; status: number; latency_ms: number; message: string };

export type ChatResult = { status: number; retry_after_s: number | null; error: string | null; redacted: number };

// guard: the global default. project: this project's override (null = follows the global default).
// effective: what llm_chat actually enforces right now (the project override, else the global default).
export type PrivacySettings = { guard: boolean; project: boolean | null; effective: boolean };

export function privacyGet(): Promise<PrivacySettings> {
  return invoke("privacy_get", {});
}

export function privacySet(guard: boolean): Promise<PrivacySettings> {
  return invoke("privacy_set", { guard });
}

// guard: null makes the open project follow the global default again
export function privacyProjectSet(guard: boolean | null): Promise<PrivacySettings> {
  return invoke("privacy_project_set", { guard });
}

export type LlmEvent = { event: "chunk"; data: { data: unknown } } | { event: "done" };

// extra_content.google.thought_signature: Gemini 3 needs it echoed back on earlier tool calls
export type OpenAiToolCall = { id: string; type: "function"; function: { name: string; arguments: string }; extra_content?: { google: { thought_signature: string } } };

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export type ChatBodyMessage = {
  role: string;
  content: string | ContentPart[];
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  reasoning?: string;
};

export type ChatBody = {
  messages: ChatBodyMessage[];
  max_tokens?: number;
  model?: string;
  tools?: unknown[];
  tool_choice?: string;
};

export function configGet(): Promise<ConfigView> {
  return invoke("config_get", {});
}

export function configSetProvider(id: string, patch: ProviderPatch): Promise<ConfigView> {
  return invoke("config_set_provider", { id, patch });
}

export function configSetOrder(ids: string[]): Promise<ConfigView> {
  return invoke("config_set_order", { ids });
}

export type NewProvider = {
  name: string;
  base_url: string;
  model: string;
  native_tools: boolean;
  context_tokens: number;
};

export function configAddProvider(provider: NewProvider): Promise<ConfigView> {
  return invoke("config_add_provider", { provider });
}

export function configRemoveProvider(id: string): Promise<ConfigView> {
  return invoke("config_remove_provider", { id });
}

export function llmModels(providerId: string): Promise<string[]> {
  return invoke("llm_models", { providerId });
}

export function llmTest(providerId: string, keyIndex = 0): Promise<TestResult> {
  return invoke("llm_test", { providerId, keyIndex });
}

export function llmChat(
  requestId: string,
  providerId: string,
  body: ChatBody,
  keyIndex: number,
  onEvent: (event: LlmEvent) => void,
): Promise<ChatResult> {
  const channel = new Channel<LlmEvent>();
  channel.onmessage = onEvent;
  return invoke("llm_chat", { requestId, providerId, body, keyIndex, onEvent: channel });
}

export function llmCancel(requestId: string): Promise<void> {
  return invoke("llm_cancel", { requestId });
}

export type ToolCardStatus = "auto" | "pending" | "applied" | "denied" | "failed" | "ran";

export type ToolCard = {
  name: string;
  args: string;
  permission: "read" | "edit" | "command" | "skill";
  status: ToolCardStatus;
  summary: string;
  diff?: string;
  output?: string;
  // maps an applied edit card to the checkpoint it created, for the Undo button
  checkpoint_id?: number;
  reverted?: boolean;
};

// One finished turn's file edits + commands, shown as the "Done" card and excluded from the model history.
export type DoneSummary = {
  status: "done" | "stopped" | "failed";
  reason?: string;
  files: { path: string; added: number; removed: number; checkpoint_id?: number }[];
  commands: { command: string; status: string }[];
  check?: { command: string; ok: boolean };
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  images?: string[];
  display?: string;
  provider?: string;
  model?: string;
  error?: string;
  switches?: { from: string; reason: string; to?: string }[];
  ttft_ms?: number;
  created_at: number;
  tool_calls?: { id: string; name: string; args: string; signature?: string }[];
  tool_call_id?: string;
  // gpt-oss's reasoning text (Groq), kept so it can be sent back on the next turn; never shown in the UI
  reasoning?: string;
  tool?: ToolCard;
  // true for a plan-mode final answer, so it can show Approve plan / Edit plan
  plan?: boolean;
  // secrets replaced with [REDACTED:<kind>] before this message's request was sent
  redacted?: number;
  // end-of-turn summary card; never sent back to the model (see toSendMessages)
  done?: DoneSummary;
};

export type Session = {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  pinned_provider: string | null;
  project_root: string | null;
  messages: ChatMessage[];
  plan_mode?: boolean;
};

export type SessionSummary = { id: string; title: string; updated_at: number; project_root?: string | null };

export function usageLoad(): Promise<Record<string, unknown>> {
  return invoke("usage_load", {});
}

export function usageSave(usage: Record<string, unknown>): Promise<void> {
  return invoke("usage_save", { usage });
}

export function routerLog(entry: Record<string, unknown>): Promise<void> {
  return invoke("router_log", { entry });
}

export function sessionsList(): Promise<SessionSummary[]> {
  return invoke("sessions_list", {});
}

export function sessionLoad(id: string): Promise<Session> {
  return invoke("session_load", { id });
}

export function sessionSave(session: Session): Promise<void> {
  return invoke("session_save", { session });
}

export function sessionDelete(id: string): Promise<void> {
  return invoke("session_delete", { id });
}

export type ContextFolder = { path: string; tree: string; readme: string | null };

// suggested_context: team docs found for this repo (e.g. others/docs/grill-me/<name>/<branch>) not yet added as context
export type ProjectInfo = { root: string; name: string; repo_map: string; rules: string | null; context: ContextFolder[]; suggested_context: string[] };
export type ReadResult = { path: string; text: string; start: number; end: number; total_lines: number };
export type Hit = { path: string; line: number; text: string };
export type Preview = { path: string; before: string; after: string; before_hash: string };
export type CmdResult = { code: number | null; timed_out: boolean; cancelled: boolean; running: boolean; pid: number; tail: string };
export type Permissions = { command_allowlist: string[] };

export function projectOpen(path: string): Promise<ProjectInfo> {
  return invoke("project_open", { path });
}

export function fsRead(path: string, start?: number, end?: number): Promise<ReadResult> {
  return invoke("fs_read", { path, start, end });
}

export function fsList(path: string, depth?: number): Promise<string[]> {
  return invoke("fs_list", { path, depth });
}

export function fsSearch(pattern: string, glob?: string): Promise<Hit[]> {
  return invoke("fs_search", { pattern, glob });
}

export function fsEditPreview(path: string, oldText: string, newText: string): Promise<Preview> {
  return invoke("fs_edit_preview", { path, oldText, newText });
}

export function fsWritePreview(path: string, content: string): Promise<Preview> {
  return invoke("fs_write_preview", { path, content });
}

// Saves a checkpoint (the file before this edit) under the session so the edit can be undone
export function fsApply(sessionId: string, path: string, content: string, expectedHash: string): Promise<void> {
  return invoke("fs_apply", { sessionId, path, content, expectedHash });
}

export type Checkpoint = { id: number; path: string; ts: number; existed: boolean; reverted: boolean };
export type RevertResult = { id: number; ok: boolean; error: string | null };

export function checkpointList(sessionId: string): Promise<Checkpoint[]> {
  return invoke("checkpoint_list", { sessionId });
}

// Reverts newest first; refuses a file that changed after the edit
export function checkpointRevert(sessionId: string, ids: number[]): Promise<RevertResult[]> {
  return invoke("checkpoint_revert", { sessionId, ids });
}

export function verifyGet(): Promise<string | null> {
  return invoke("verify_get", {});
}

export function verifySet(command: string | null): Promise<string | null> {
  return invoke("verify_set", { command });
}

export type SessionHit = { id: string; title: string; updated_at: number; snippet: string };

export function sessionsSearch(query: string): Promise<SessionHit[]> {
  return invoke("sessions_search", { query });
}

// path comes from the save dialog; Rust only writes files ending in .md
export function exportMarkdown(path: string, content: string): Promise<void> {
  return invoke("export_markdown", { path, content });
}

export type DayStat = { day: string; provider: string; requests: number; ok: number; failed: number; rate_limited: number };

export function routerStats(days: number): Promise<DayStat[]> {
  return invoke("router_stats", { days });
}

export function cmdRun(
  requestId: string,
  command: string,
  timeoutS: number | undefined,
  onLine: (line: string) => void,
  background = false,
): Promise<CmdResult> {
  const channel = new Channel<string>();
  channel.onmessage = onLine;
  return invoke("cmd_run", { requestId, command, timeoutS, background, onLine: channel });
}

export function soundPlay(name: "splash" | "done" | "attention"): Promise<void> {
  return invoke("sound_play", { name });
}

export function cmdCancel(requestId: string): Promise<void> {
  return invoke("cmd_cancel", { requestId });
}

export function permsGet(): Promise<Permissions> {
  return invoke("perms_get", {});
}

export function permsSet(commandAllowlist: string[]): Promise<Permissions> {
  return invoke("perms_set", { commandAllowlist });
}

export type SkillMeta = {
  id: string;
  kind: "skill" | "command";
  name: string;
  description: string;
  argument_hint: string | null;
  source: "project" | "nexus" | "import" | "builtin";
  applied: boolean;
  enabled: boolean;
};

export type SkillList = { skills: SkillMeta[]; commands: SkillMeta[]; applied: string };

export type SkillsConfig = { dirs: string[]; builtin: boolean };

export function skillsScan(): Promise<SkillList> {
  return invoke("skills_scan", {});
}

export function skillsRead(id: string): Promise<string> {
  return invoke("skills_read", { id });
}

export function skillsConfigGet(): Promise<SkillsConfig> {
  return invoke("skills_config_get", {});
}

export function skillsConfigSet(dirs: string[]): Promise<SkillsConfig> {
  return invoke("skills_config_set", { dirs });
}

export function skillsToggle(id: string, enabled: boolean): Promise<void> {
  return invoke("skills_toggle", { id, enabled });
}

export type ChatMeta = {
  id: string;
  source: "claude" | "cursor";
  title: string;
  project_path: string | null;
  updated_at: number;
  messages: number;
};

export type ImportedMessage = { role: "user" | "assistant"; text: string };

export function importList(source: "claude" | "cursor"): Promise<ChatMeta[]> {
  return invoke("import_list", { source });
}

export function importRead(source: "claude" | "cursor", id: string): Promise<ImportedMessage[]> {
  return invoke("import_read", { source, id });
}

export function contextGet(): Promise<ContextFolder[]> {
  return invoke("context_get", {});
}

export function contextSet(paths: string[]): Promise<ContextFolder[]> {
  return invoke("context_set", { paths });
}
