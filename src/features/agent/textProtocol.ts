// Text-mode tool protocol: lets providers without native function calling use one <tool> block per turn.
import type { ToolSchema } from "@/features/agent/tools";
import type { SendMessage } from "@/features/chat/send";

export function protocolPrompt(tools: ToolSchema[]): string {
  const lines = tools.map((t) => {
    const props = (t.function.parameters as { properties?: Record<string, unknown> }).properties ?? {};
    return `${t.function.name}(${Object.keys(props).join(", ")}) — ${t.function.description}`;
  });
  return [
    'To use a tool reply with exactly one block and nothing after it: <tool name="read_file">{"path":"src/a.js"}</tool>',
    ...lines,
  ].join("\n");
}

export type ParsedToolBlock = { before: string; call: { name: string; args: string } | null; error?: string };

// tolerates a ``` fence wrapped around the tag, and whitespace/newlines inside it
const FENCED_RE = /```(?:\w+)?\s*\n?([\s\S]*?)```/;
const TOOL_RE = /<tool\s+name\s*=\s*"([^"]+)"\s*>\s*([\s\S]*?)\s*<\/tool>/;

export function parseToolBlock(content: string): ParsedToolBlock {
  const direct = content.match(TOOL_RE);
  if (direct) return finishBlock(content.slice(0, direct.index), direct[1], direct[2]);

  const fence = content.match(FENCED_RE);
  const inner = fence?.[1].match(TOOL_RE);
  if (fence && inner) return finishBlock(content.slice(0, fence.index), inner[1], inner[2]);

  return { before: content, call: null };
}

function finishBlock(before: string, name: string, argsText: string): ParsedToolBlock {
  const args = argsText.trim() || "{}";
  try {
    JSON.parse(args);
  } catch (e) {
    return { before, call: null, error: `tool block JSON: ${(e as Error).message}` };
  }
  return { before, call: { name, args } };
}

// Text-mode providers only take a plain string; a message with images becomes its text plus a placeholder per image.
function flattenContent(m: Pick<SendMessage, "content" | "images">): string {
  if (!m.images || m.images.length === 0) return m.content;
  const placeholder = m.images.map(() => "[image]").join(" ");
  return m.content ? `${m.content}\n${placeholder}` : placeholder;
}

// Converts stored native-shape history into the plain-text wire form a text-mode provider understands.
export function toTextHistory(messages: SendMessage[]): SendMessage[] {
  const nameOf = new Map<string, string>();
  return messages.map((m) => {
    if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
      const tags = m.tool_calls.map((tc) => {
        nameOf.set(tc.id, tc.name);
        return `<tool name="${tc.name}">${tc.args}</tool>`;
      });
      return { role: "assistant" as const, content: [flattenContent(m), ...tags].filter(Boolean).join("\n") };
    }
    if (m.role === "tool") {
      const name = (m.tool_call_id && nameOf.get(m.tool_call_id)) || "tool";
      return { role: "user" as const, content: `<result name="${name}">${m.content}</result>` };
    }
    return { role: m.role, content: flattenContent(m) };
  });
}
