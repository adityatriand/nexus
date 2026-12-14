import { Channel, invoke } from "@tauri-apps/api/core";

export type ProviderView = {
  id: string;
  name: string;
  base_url: string;
  enabled: boolean;
  has_key: boolean;
  key_hint: string | null;
  model: string;
  account_id: string | null;
  needs_account_id: boolean;
  rpm: number | null;
  daily: number | null;
  monthly: number | null;
  context_tokens: number;
  native_tools: boolean;
  note: string;
};

export type ConfigView = { providers: ProviderView[] };

export type ProviderPatch = {
  api_key?: string;
  enabled?: boolean;
  model?: string;
  account_id?: string;
  rpm?: number | null;
  daily?: number | null;
  monthly?: number | null;
};

export type ImportResult = { imported: string[]; ignored: string[] };

export type TestResult = { ok: boolean; status: number; latency_ms: number; message: string };

export type ChatResult = { status: number; retry_after_s: number | null; error: string | null };

export type LlmEvent = { event: "chunk"; data: { data: unknown } } | { event: "done" };

export type ChatBody = {
  messages: { role: string; content: string }[];
  max_tokens?: number;
  model?: string;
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

export function configImportEnv(path: string): Promise<ImportResult> {
  return invoke("config_import_env", { path });
}

export function llmModels(providerId: string): Promise<string[]> {
  return invoke("llm_models", { providerId });
}

export function llmTest(providerId: string): Promise<TestResult> {
  return invoke("llm_test", { providerId });
}

export function llmChat(
  requestId: string,
  providerId: string,
  body: ChatBody,
  onEvent: (event: LlmEvent) => void,
): Promise<ChatResult> {
  const channel = new Channel<LlmEvent>();
  channel.onmessage = onEvent;
  return invoke("llm_chat", { requestId, providerId, body, onEvent: channel });
}

export function llmCancel(requestId: string): Promise<void> {
  return invoke("llm_cancel", { requestId });
}

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  provider?: string;
  model?: string;
  error?: string;
  switches?: { from: string; reason: string }[];
  ttft_ms?: number;
  created_at: number;
};

export type Session = {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  pinned_provider: string | null;
  messages: ChatMessage[];
};

export type SessionSummary = { id: string; title: string; updated_at: number };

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
