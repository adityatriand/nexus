import { useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { deltaText } from "@/features/providers/deltaText";
import type { ChatResult, ProviderView } from "@/lib/tauri";
import { llmCancel, llmChat } from "@/lib/tauri";

const DEFAULT_PROMPT = "Write a one-line JavaScript function that reverses a string.";

// Providers come from ProvidersPage so keys saved or imported there show up here at once
export function Playground({ providers }: { providers: ProviderView[] }) {
  const [picked, setPicked] = useState("");
  const providerId = providers.some((p) => p.id === picked) ? picked : (providers[0]?.id ?? "");
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [output, setOutput] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ChatResult | null>(null);
  const [error, setError] = useState("");
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [ttftMs, setTtftMs] = useState<number | null>(null);
  const requestIdRef = useRef<string | null>(null);

  const handleSend = useCallback(async () => {
    if (!providerId) return;
    const requestId = crypto.randomUUID();
    requestIdRef.current = requestId;
    setSending(true);
    setOutput("");
    setResult(null);
    setError("");
    setElapsedMs(null);
    setTtftMs(null);
    const start = performance.now();
    let firstTokenAt: number | null = null;
    try {
      const res = await llmChat(
        requestId,
        providerId,
        { messages: [{ role: "user", content: prompt }], max_tokens: 400 },
        (event) => {
          if (event.event === "chunk") {
            if (firstTokenAt === null) firstTokenAt = performance.now();
            setOutput((prev) => prev + deltaText(event.data.data));
          }
        },
      );
      setResult(res);
      if (res.error) setError(res.error);
    } catch (e) {
      setError(String(e));
    } finally {
      setSending(false);
      setElapsedMs(performance.now() - start);
      setTtftMs(firstTokenAt !== null ? firstTokenAt - start : null);
    }
  }, [providerId, prompt]);

  const handleStop = useCallback(async () => {
    if (requestIdRef.current) await llmCancel(requestIdRef.current);
  }, []);

  return (
    <section className="flex flex-col gap-4 p-6">
      <h2 className="font-display text-xl font-semibold">Stream test</h2>

      <div className="flex flex-col gap-1">
        <label htmlFor="playground-provider" className="text-sm text-muted-foreground">
          Provider
        </label>
        <select
          id="playground-provider"
          className="h-10 w-64 rounded-md border border-input bg-transparent px-3 text-sm"
          value={providerId}
          onChange={(e) => setPicked(e.target.value)}
        >
          {providers.length === 0 && <option value="">No provider has a key yet</option>}
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="playground-prompt" className="text-sm text-muted-foreground">
          Prompt
        </label>
        <textarea
          id="playground-prompt"
          className="min-h-20 w-full rounded-md border border-input bg-transparent p-3 text-sm"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </div>

      <div className="flex items-center gap-3">
        <Button type="button" className="h-10" disabled={sending || !providerId} onClick={handleSend}>
          {sending ? "Sending…" : "Send"}
        </Button>
        <Button type="button" variant="outline" className="h-10" disabled={!sending} onClick={handleStop}>
          Stop
        </Button>
      </div>

      <pre className="min-h-24 whitespace-pre-wrap rounded-md border border-border bg-card p-3 text-sm">{output}</pre>

      <div className="flex flex-col gap-1 text-sm text-muted-foreground">
        {result && <span>{`HTTP ${result.status}`}</span>}
        {error && <span className="text-destructive">{error}</span>}
        {elapsedMs !== null && <span>{`${Math.round(elapsedMs)}ms total`}</span>}
        {ttftMs !== null && <span>{`${Math.round(ttftMs)}ms to first token`}</span>}
      </div>
    </section>
  );
}
