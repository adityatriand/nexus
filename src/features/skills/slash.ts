// Pure helpers for the slash menu: parse what the user typed, expand a command body with its arguments.
export type ParsedSlash = { name: string; args: string };

const SLASH_RE = /^\/(\S+)(?:\s+([\s\S]*))?$/;

export function parseSlash(text: string): ParsedSlash | null {
  const m = text.match(SLASH_RE);
  if (!m) return null;
  return { name: m[1], args: (m[2] ?? "").trim() };
}

export function expandCommand(body: string, args: string): string {
  if (body.includes("$ARGUMENTS")) return body.split("$ARGUMENTS").join(args);
  return args ? `${body}\n\nArguments: ${args}` : body;
}
