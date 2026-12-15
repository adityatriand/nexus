// Pure accumulator for streamed OpenAI-style tool_calls deltas (no React, no Tauri).
export type ToolCallDelta = { index: number; id?: string; function?: { name?: string; arguments?: string }; extra_content?: { google?: { thought_signature?: string } } };

type Entry = { index: number; id: string; name: string; args: string; signature?: string };

export type ToolCallState = Entry[];

export const EMPTY_STATE: ToolCallState = [];

function extractDeltas(chunk: unknown): ToolCallDelta[] {
  if (typeof chunk !== "object" || chunk === null) return [];
  const choices = (chunk as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return [];
  const delta = (choices[0] as { delta?: unknown })?.delta;
  if (typeof delta !== "object" || delta === null) return [];
  const toolCalls = (delta as { tool_calls?: unknown }).tool_calls;
  return Array.isArray(toolCalls) ? (toolCalls as ToolCallDelta[]) : [];
}

export function accumulate(state: ToolCallState, chunk: unknown): ToolCallState {
  const deltas = extractDeltas(chunk);
  if (deltas.length === 0) return state;

  const next = state.map((e) => ({ ...e }));
  for (const d of deltas) {
    let entry = next.find((e) => e.index === d.index);
    if (!entry) {
      entry = { index: d.index, id: "", name: "", args: "" };
      next.push(entry);
    }
    if (d.id) entry.id = d.id;
    if (d.function?.name) entry.name += d.function.name;
    if (d.function?.arguments) entry.args += d.function.arguments;
    const sig = d.extra_content?.google?.thought_signature;
    if (sig) entry.signature = sig;
  }
  return next;
}

export function finish(state: ToolCallState): { id: string; name: string; args: string; signature?: string }[] {
  return [...state]
    .sort((a, b) => a.index - b.index)
    // some providers omit ids; an empty id would hide the approval card and wait forever
    .map(({ id, name, args, signature }) => ({ id: id || `call_${crypto.randomUUID().slice(0, 8)}`, name, args, ...(signature ? { signature } : {}) }));
}
