import { describe, expect, it } from "vitest";
import { humanizeProviderError } from "@/features/chat/providerError";

describe("humanizeProviderError", () => {
  it("maps 413 to a request-too-large message, regardless of body", () => {
    const body = JSON.stringify({
      error: { message: "Request too large for model `openai/gpt-oss-120b` in organization `org_abc123def456ghi789`." },
    });
    expect(humanizeProviderError(413, body)).toBe("request too large for its free limit");
  });

  it("maps a 'too large' message without a 413 status the same way", () => {
    expect(humanizeProviderError(400, JSON.stringify({ message: "maximum context length exceeded" }))).toBe(
      "request too large for its free limit",
    );
  });

  it("maps 429 to rate limited", () => {
    expect(humanizeProviderError(429, null)).toBe("rate limited");
  });

  it("maps 5xx to temporarily unavailable", () => {
    expect(humanizeProviderError(503, "{}")).toBe("temporarily unavailable");
  });

  it("maps status 0 to no response", () => {
    expect(humanizeProviderError(0, null)).toBe("no response");
  });

  it("falls back to HTTP <status> when there is no body", () => {
    expect(humanizeProviderError(418, null)).toBe("HTTP 418");
  });

  it("strips the organization clause and long ids, and truncates to ~80 chars", () => {
    const body = JSON.stringify({ error: { message: `${"x".repeat(100)} in organization \`org_verylongidvalue1234567890\`` } });
    const out = humanizeProviderError(400, body);
    expect(out).not.toContain("organization");
    expect(out.length).toBeLessThanOrEqual(80);
  });

  it("passes through a plain-text (non-JSON) body", () => {
    expect(humanizeProviderError(400, "service unavailable")).toBe("service unavailable");
  });

  it("unwraps Gemini's array-wrapped error body", () => {
    const body = '[{"error":{"code":400,"message":"bad tool message","status":"INVALID_ARGUMENT"}}]';
    expect(humanizeProviderError(400, body)).toBe("bad tool message");
  });
});
