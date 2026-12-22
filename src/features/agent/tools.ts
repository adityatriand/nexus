// Agent tool schemas (OpenAI function-calling shape) and the read-tool executor.
import { fsList, fsRead, fsSearch } from "@/lib/tauri";

export type ToolSchema = { type: "function"; function: { name: string; description: string; parameters: object } };

export const TOOLS: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read lines from a file in the project (≤400 lines per call).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          start: { type: "number" },
          end: { type: "number" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "List files and folders under a path in the project.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, depth: { type: "number" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search",
      description: "Regex search across the project, ≤50 hits.",
      parameters: {
        type: "object",
        properties: { pattern: { type: "string" }, glob: { type: "string" } },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace one exact, unique occurrence of old_text with new_text in an existing file. Needs approval.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          old_text: { type: "string" },
          new_text: { type: "string" },
        },
        required: ["path", "old_text", "new_text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file with the given content. Needs approval.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "Run a shell command in the project root. Needs approval unless already allowlisted.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          background: {
            type: "boolean",
            description: "true for dev servers, watchers and anything that never exits: returns after 10s and leaves it running",
          },
        },
        required: ["command"],
      },
    },
  },
];

export const USE_SKILL_TOOL: ToolSchema = {
  type: "function",
  function: {
    name: "use_skill",
    description: "Load the full instructions for a skill by name, when one fits the task.",
    parameters: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
  },
};

export type Permission = "read" | "edit" | "command" | "skill";

export function permissionOf(name: string): Permission | null {
  switch (name) {
    case "read_file":
    case "list_dir":
    case "search":
      return "read";
    case "edit_file":
    case "write_file":
      return "edit";
    case "run_command":
      return "command";
    case "use_skill":
      return "skill";
    default:
      return null;
  }
}

const MAX_RESULT_CHARS = 12_000;

export function capResult(text: string): string {
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n… (truncated)` : text;
}

// Runs the three read-only tools directly (no approval gate) and formats the result as plain text.
export async function execRead(name: string, args: Record<string, unknown>): Promise<string> {
  if (name === "read_file") {
    // some models send line_start/line_end instead of start/end; accept both
    const start = (args.start ?? args.line_start) as number | undefined;
    const end = (args.end ?? args.line_end) as number | undefined;
    const r = await fsRead(args.path as string, start, end);
    return capResult(r.text);
  }
  if (name === "list_dir") {
    const entries = await fsList(args.path as string, args.depth as number | undefined);
    return capResult(entries.join("\n") || "(empty)");
  }
  if (name === "search") {
    const hits = await fsSearch(args.pattern as string, args.glob as string | undefined);
    return capResult(hits.length > 0 ? hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n") : "no matches");
  }
  throw new Error(`execRead called for non-read tool: ${name}`);
}
