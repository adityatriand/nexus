// Extracts the streamed text from one OpenAI-style SSE chunk, "" when there is none.
export function deltaText(chunk: unknown): string {
  if (typeof chunk !== "object" || chunk === null) return "";
  const choices = (chunk as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";
  const delta = (choices[0] as { delta?: unknown })?.delta;
  if (typeof delta !== "object" || delta === null) return "";
  const content = (delta as { content?: unknown }).content;
  return typeof content === "string" ? content : "";
}

// Extracts streamed reasoning text (gpt-oss style "reasoning"/"reasoning_content"), "" when there is none.
export function reasoningDelta(chunk: unknown): string {
  if (typeof chunk !== "object" || chunk === null) return "";
  const choices = (chunk as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";
  const delta = (choices[0] as { delta?: unknown })?.delta;
  if (typeof delta !== "object" || delta === null) return "";
  const { reasoning, reasoning_content } = delta as { reasoning?: unknown; reasoning_content?: unknown };
  const text = reasoning ?? reasoning_content;
  return typeof text === "string" ? text : "";
}

// Extracts choices[0].finish_reason from one chunk, null when absent.
export function finishReason(chunk: unknown): string | null {
  if (typeof chunk !== "object" || chunk === null) return null;
  const choices = (chunk as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const reason = (choices[0] as { finish_reason?: unknown })?.finish_reason;
  return typeof reason === "string" ? reason : null;
}
