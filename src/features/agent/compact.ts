// Deterministic context-budget trim for an outgoing message list. Pure, no extra LLM calls, never mutates the session.
import type { SendMessage } from "@/features/chat/send";

// Same 4-chars-per-token estimate this module uses for text, applied to one image.
const IMAGE_TOKEN_CHARS = 4000;

function contentChars(content: { content: string; images?: string[] }): number {
  return content.content.length + (content.images?.length ?? 0) * IMAGE_TOKEN_CHARS;
}

export function estimateTokens(messages: { content: string; images?: string[] }[], tools?: unknown[]): number {
  const messageChars = messages.reduce((sum, m) => sum + contentChars(m), 0);
  const toolsChars = tools ? JSON.stringify(tools).length : 0;
  return Math.ceil((messageChars + toolsChars) / 4);
}

// Images are only useful on the most recent turn; older ones become a text placeholder so compaction can drop them.
// Images travel only with the latest user message; older ones become "[image]" so one paste doesn't
// lock the rest of the session to image models or resend the pictures every turn.
export function stripOldImages(messages: SendMessage[]): SendMessage[] {
  let lastUser = -1;
  messages.forEach((m, i) => {
    if (m.role === "user") lastUser = i;
  });
  return messages.map((m, i) => {
    if (i === lastUser || !(m.role === "user" && (m.images?.length ?? 0) > 0)) return m;
    const placeholder = m.images!.map(() => "[image]").join(" ");
    return { ...m, content: m.content ? `${m.content}\n${placeholder}` : placeholder, images: undefined };
  });
}

export function compact(messages: SendMessage[], budget: number, tools?: unknown[]): SendMessage[] {
  if (estimateTokens(messages, tools) <= budget) return messages;

  // (a) blank tool results older than the last 6 messages
  const cutoff = messages.length - 6;
  const blanked = messages.map((m, i) => (m.role === "tool" && i < cutoff ? { ...m, content: "[earlier tool output removed]" } : m));
  if (estimateTokens(blanked, tools) <= budget) return blanked;

  // (a2) drop images from every user turn but the last one that has them
  const imageTrimmed = stripOldImages(blanked);
  if (estimateTokens(imageTrimmed, tools) <= budget) return imageTrimmed;

  // (b) drop the oldest non-system messages, keeping an assistant tool_calls message paired with its tool
  // results, and never dropping past the latest user message
  const headEnd = Math.max(imageTrimmed.findIndex((m) => m.role !== "system"), 0);
  const lastUserAt = imageTrimmed.map((m) => m.role).lastIndexOf("user");

  let start = headEnd;
  while (start < lastUserAt && estimateTokens([...imageTrimmed.slice(0, headEnd), ...imageTrimmed.slice(start)], tools) > budget) {
    let next = start + 1;
    if (imageTrimmed[start].role === "assistant" && (imageTrimmed[start].tool_calls?.length ?? 0) > 0) {
      while (next < imageTrimmed.length && imageTrimmed[next].role === "tool") next++;
    }
    if (next > lastUserAt) break;
    start = next;
  }

  if (start === headEnd) return imageTrimmed;
  const note: SendMessage = { role: "user", content: `[${start - headEnd} earlier messages omitted to fit the model's context]` };
  return [...imageTrimmed.slice(0, headEnd), note, ...imageTrimmed.slice(start)];
}
