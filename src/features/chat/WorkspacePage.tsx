import { useCallback, useEffect, useRef, useState } from "react";
import { Composer } from "@/features/chat/Composer";
import { MessageList } from "@/features/chat/MessageList";
import { RouterPanel } from "@/features/chat/RouterPanel";
import { sendWithFallback } from "@/features/chat/send";
import { Sidebar } from "@/features/chat/Sidebar";
import { useChatStore } from "@/features/chat/store";
import { pick, type Usage } from "@/features/router/router";
import type { ChatMessage, ProviderView, Session } from "@/lib/tauri";
import { configGet, llmCancel, sessionDelete, sessionLoad, sessionSave, sessionsList, usageLoad } from "@/lib/tauri";

function newSession(): Session {
  const now = Date.now();
  return { id: crypto.randomUUID(), title: "", created_at: now, updated_at: now, pinned_provider: null, messages: [] };
}

function noProviderMessage(until: number | null): string {
  if (until === null) return "Add a key in Providers";
  const d = new Date(until);
  return `No provider available until ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function WorkspacePage() {
  const { state, dispatch } = useChatStore();
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [usage, setUsage] = useState<Usage>({});
  // sendWithFallback mutates this set as it walks the chain; invalidView is the read-only copy the UI renders from
  const invalidRef = useRef<Set<string>>(new Set());
  const [invalidView, setInvalidView] = useState<Set<string>>(new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [lastSwitch, setLastSwitch] = useState<{ from: string; reason: string; at: number } | null>(null);
  const [sending, setSending] = useState(false);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const requestIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    configGet().then((c) => setProviders(c.providers));
    sessionsList().then((s) => dispatch({ type: "sessions", sessions: s }));
    usageLoad().then((u) => setUsage(u as Usage));
  }, [dispatch]);

  const handleNew = useCallback(() => {
    dispatch({ type: "open", session: newSession() });
  }, [dispatch]);

  const handleOpen = useCallback(
    async (id: string) => {
      dispatch({ type: "open", session: await sessionLoad(id) });
    },
    [dispatch],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      await sessionDelete(id);
      dispatch({ type: "sessions", sessions: await sessionsList() });
      if (state.current?.id === id) dispatch({ type: "close" });
    },
    [dispatch, state.current?.id],
  );

  const handlePinChange = useCallback(
    async (providerId: string | null) => {
      if (!state.current) return;
      dispatch({ type: "pin", providerId });
      await sessionSave({ ...state.current, pinned_provider: providerId });
    },
    [dispatch, state.current],
  );

  const handleStop = useCallback(async () => {
    cancelledRef.current = true;
    if (requestIdRef.current) await llmCancel(requestIdRef.current);
  }, []);

  const handleSend = useCallback(
    async (text: string) => {
      const session = state.current;
      if (!session) return;
      const userMsg: ChatMessage = { id: crypto.randomUUID(), role: "user", content: text, created_at: Date.now() };
      const assistantId = crypto.randomUUID();
      const assistantMsg: ChatMessage = { id: assistantId, role: "assistant", content: "", created_at: Date.now() };
      dispatch({ type: "append", message: userMsg });
      dispatch({ type: "append", message: assistantMsg });

      const requestId = crypto.randomUUID();
      requestIdRef.current = requestId;
      cancelledRef.current = false;
      setSending(true);
      setStreamingId(assistantId);

      let content = "";
      const switches: { from: string; reason: string }[] = [];
      // failed or cancelled turns have empty content, which some providers reject with 400
      const history = [...session.messages, userMsg]
        .filter((m) => m.content.trim() && !m.error)
        .map((m) => ({ role: m.role, content: m.content }));

      const result = await sendWithFallback({
        requestId,
        providers,
        usage,
        invalid: invalidRef.current,
        pinned: session.pinned_provider,
        messages: history,
        onText: (delta) => {
          content += delta;
          dispatch({ type: "appendText", id: assistantId, delta });
        },
        onSwitch: (sw) => {
          content = "";
          switches.push(sw);
          dispatch({ type: "addSwitch", id: assistantId, sw });
          setLastSwitch({ ...sw, at: Date.now() });
        },
        onUsage: setUsage,
        isCancelled: () => cancelledRef.current,
      });

      requestIdRef.current = null;
      setSending(false);
      setStreamingId(null);
      setInvalidView(new Set(invalidRef.current));

      const finalAssistant: ChatMessage = {
        ...assistantMsg,
        content,
        switches: switches.length > 0 ? switches : undefined,
        ...(result.ok
          ? { provider: result.provider, model: result.model, ttft_ms: result.ttftMs ?? undefined }
          : { error: result.cancelled ? "Cancelled" : noProviderMessage(result.until) }),
      };
      if (result.ok) setActiveId(result.provider);

      const finalSession: Session = {
        ...session,
        title: session.title || text.slice(0, 60),
        updated_at: Date.now(),
        messages: [...session.messages, userMsg, finalAssistant],
      };
      dispatch({ type: "open", session: finalSession });
      await sessionSave(finalSession);
      dispatch({ type: "sessions", sessions: await sessionsList() });
    },
    [dispatch, providers, state.current, usage],
  );

  const providersWithKeys = providers.filter((p) => p.has_key);
  const noneAvailable =
    state.current && pick(providers, usage, Date.now(), { invalid: invalidView, tried: new Set(), pinned: state.current.pinned_provider });

  return (
    <div className="flex h-full flex-col lg:flex-row">
      <aside className="w-full shrink-0 border-b border-border lg:w-56 lg:border-r lg:border-b-0">
        <Sidebar
          sessions={state.sessions}
          currentId={state.current?.id ?? null}
          onNew={handleNew}
          onOpen={handleOpen}
          onDelete={handleDelete}
        />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {state.current ? (
          <>
            <header className="flex items-center justify-between gap-3 border-b border-border p-3">
              <h2 className="truncate font-display text-base font-semibold">{state.current.title || "New session"}</h2>
              <div className="flex flex-col gap-1">
                <label htmlFor="pin-provider" className="sr-only">
                  Pin provider
                </label>
                <select
                  id="pin-provider"
                  className="h-10 rounded-md border border-input bg-transparent px-3 text-sm"
                  value={state.current.pinned_provider ?? ""}
                  onChange={(e) => handlePinChange(e.target.value || null)}
                >
                  <option value="">Auto (router)</option>
                  {providersWithKeys.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </header>
            <div className="flex-1 overflow-y-auto">
              <MessageList messages={state.current.messages} streamingId={streamingId} />
            </div>
            {noneAvailable?.provider === null && !sending && (
              <p className="px-3 text-sm text-muted-foreground">{noProviderMessage(noneAvailable.until)}</p>
            )}
            <Composer disabled={sending || noneAvailable?.provider === null} sending={sending} onSend={handleSend} onStop={handleStop} />
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Pick a session or start a new one.
          </div>
        )}
      </div>

      <aside className="w-full shrink-0 border-t border-border lg:w-72 lg:border-t-0 lg:border-l">
        <RouterPanel providers={providers} usage={usage} invalid={invalidView} activeId={activeId} lastSwitch={lastSwitch} />
      </aside>
    </div>
  );
}
