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
