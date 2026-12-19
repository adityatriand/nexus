// Turns a raw provider error (HTTP status + response body) into one short, human sentence for the
// provider-switch note; pure, no React/Tauri.

type ErrorBody = { error?: { message?: string } | string; message?: string };

function extractMessage(body: string | null): string {
  if (!body) return "";
  try {
    const parsed = JSON.parse(body) as ErrorBody | ErrorBody[];
    // Gemini wraps its error object in an array: [{"error": {...}}]
    const raw = Array.isArray(parsed) ? parsed[0] : parsed;
    const msg = typeof raw.error === "string" ? raw.error : (raw.error?.message ?? raw.message);
    return msg ?? "";
  } catch {
    return body;
  }
}

function clean(message: string): string {
  return message
    .replace(/\s*in organization `[^`]*`/i, "")
    .replace(/\b[A-Za-z0-9_-]{20,}\b/g, "…")
    .trim();
}

export function humanizeProviderError(status: number, body: string | null): string {
  const message = extractMessage(body);
  if (status === 413 || /too large|context length|maximum context/i.test(message)) return "request too large for its free limit";
  if (status === 429) return "rate limited";
  if (status >= 500 && status < 600) return "temporarily unavailable";
  if (status === 0) return "no response";
  const cleaned = clean(message);
  if (!cleaned) return `HTTP ${status}`;
  return cleaned.length > 80 ? `${cleaned.slice(0, 77)}...` : cleaned;
}
