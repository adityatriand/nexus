// First absolute "/..." path token in free text (no "~" expansion in the webview); used to
// auto-open a project when the user pastes a folder path instead of using "Open project".
export function findPath(text: string): string | null {
  for (const token of text.split(/\s+/)) {
    if (!token.startsWith("/") || token.startsWith("//")) continue;
    const trimmed = token.replace(/[.,;:!?)\]]+$/, "");
    if (trimmed.length > 1) return trimmed;
  }
  return null;
}
