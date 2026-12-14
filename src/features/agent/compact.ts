// Deterministic context-budget trim for an outgoing message list. Pure, no extra LLM calls, never mutates the session.
import type { SendMessage } from "@/features/chat/send";

export function estimateTokens(messages: { content: string }[], tools?: unknown[]): number {
  const messageChars = messages.reduce((sum, m) => sum + m.content.length, 0);
  const toolsChars = tools ? JSON.stringify(tools).length : 0;
  return Math.ceil((messageChars + toolsChars) / 4);
}

export function compact(messages: SendMessage[], budget: number, tools?: unknown[]): SendMessage[] {
  if (estimateTokens(messages, tools) <= budget) return messages;

  // (a) blank tool results older than the last 6 messages
  const cutoff = messages.length - 6;
  const blanked = messages.map((m, i) => (m.role === "tool" && i < cutoff ? { ...m, content: "[earlier tool output removed]" } : m));
  if (estimateTokens(blanked, tools) <= budget) return blanked;

  // (b) drop the oldest non-system messages, keeping an assistant tool_calls message paired with its tool
  // results, and never dropping past the latest user message
  const headEnd = Math.max(blanked.findIndex((m) => m.role !== "system"), 0);
  const lastUserAt = blanked.map((m) => m.role).lastIndexOf("user");

  let start = headEnd;
  while (start < lastUserAt && estimateTokens([...blanked.slice(0, headEnd), ...blanked.slice(start)], tools) > budget) {
    let next = start + 1;
    if (blanked[start].role === "assistant" && (blanked[start].tool_calls?.length ?? 0) > 0) {
      while (next < blanked.length && blanked[next].role === "tool") next++;
    }
    if (next > lastUserAt) break;
    start = next;
  }

  if (start === headEnd) return blanked;
  const note: SendMessage = { role: "user", content: `[${start - headEnd} earlier messages omitted to fit the model's context]` };
  return [...blanked.slice(0, headEnd), note, ...blanked.slice(start)];
}
