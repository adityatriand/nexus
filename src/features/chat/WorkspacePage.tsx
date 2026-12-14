import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { ApprovalDecision } from "@/features/agent/ApprovalCard";
import { noProviderMessage, runAgentLoop } from "@/features/agent/loop";
import { Composer } from "@/features/chat/Composer";
import { MessageList } from "@/features/chat/MessageList";
import { RouterPanel } from "@/features/chat/RouterPanel";
import { Sidebar } from "@/features/chat/Sidebar";
import { useChatStore } from "@/features/chat/store";
import { pick, type Usage } from "@/features/router/router";
import type { ChatMessage, ProjectInfo, ProviderView, Session, SkillList } from "@/lib/tauri";
import {
  configGet,
  llmCancel,
  permsGet,
  projectOpen,
  sessionDelete,
  sessionLoad,
  sessionSave,
  sessionsList,
  skillsScan,
  usageLoad,
} from "@/lib/tauri";

function newSession(): Session {
  const now = Date.now();
  return { id: crypto.randomUUID(), title: "", created_at: now, updated_at: now, pinned_provider: null, project_root: null, messages: [] };
}

export type WorkspaceHandle = { newSession: () => void; stop: () => void; isRunning: () => boolean };

export const WorkspacePage = forwardRef<WorkspaceHandle>(function WorkspacePage(_props, ref) {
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

  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [projectError, setProjectError] = useState("");
  const [skills, setSkills] = useState<SkillList>({ skills: [], commands: [] });
  const loadSkills = useCallback(() => {
    skillsScan()
      .then(setSkills)
      .catch(() => {});
  }, []);
  // "Allow edits this session" is in-memory only, for the running session; a new session starts with it off
  const sessionGrantsRef = useRef<{ editsAllowed: boolean }>({ editsAllowed: false });
  const [editsAllowedView, setEditsAllowedView] = useState(false);
  const [commandAllowlist, setCommandAllowlist] = useState<string[]>([]);
  // pending tool approvals, resolved by the ApprovalCard's buttons
  const approvalsRef = useRef<Map<string, (decision: ApprovalDecision) => void>>(new Map());

  const currentRef = useRef<Session | null>(state.current);
  useEffect(() => {
    currentRef.current = state.current;
  }, [state.current]);

  useEffect(() => {
    configGet().then((c) => setProviders(c.providers));
    sessionsList().then((s) => dispatch({ type: "sessions", sessions: s }));
    usageLoad().then((u) => setUsage(u as Usage));
    permsGet().then((p) => setCommandAllowlist(p.command_allowlist));
    loadSkills();
  }, [dispatch, loadSkills]);

  const persistSession = useCallback(async () => {
    if (currentRef.current) await sessionSave(currentRef.current);
  }, []);

  const requestApproval = useCallback((toolCallId: string): Promise<ApprovalDecision> => {
    return new Promise((resolve) => {
      approvalsRef.current.set(toolCallId, resolve);
    });
  }, []);

  const handleToolDecision = useCallback((toolCallId: string, decision: ApprovalDecision) => {
    const resolve = approvalsRef.current.get(toolCallId);
    if (!resolve) return;
    approvalsRef.current.delete(toolCallId);
    resolve(decision);
  }, []);

  const handleNew = useCallback(() => {
    dispatch({ type: "open", session: newSession() });
    setProject(null);
    setProjectError("");
    sessionGrantsRef.current.editsAllowed = false;
    setEditsAllowedView(false);
  }, [dispatch]);

  const handleOpen = useCallback(
    async (id: string) => {
      const session = await sessionLoad(id);
      dispatch({ type: "open", session });
      sessionGrantsRef.current.editsAllowed = false;
      setEditsAllowedView(false);
      if (session.project_root) {
        try {
          setProject(await projectOpen(session.project_root));
          setProjectError("");
          loadSkills();
        } catch (e) {
          setProject(null);
          setProjectError(String(e));
        }
      } else {
        setProject(null);
      }
    },
    [dispatch, loadSkills],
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

  const handleOpenProject = useCallback(async () => {
    const path = await open({ directory: true });
    if (!path || Array.isArray(path)) return;
    try {
      const info = await projectOpen(path);
      setProject(info);
      setProjectError("");
      loadSkills();
      if (state.current) {
        const next = { ...state.current, project_root: info.root };
        dispatch({ type: "open", session: next });
        await sessionSave(next);
      }
    } catch (e) {
      setProjectError(String(e));
    }
  }, [dispatch, loadSkills, state.current]);

  const handleStop = useCallback(async () => {
    cancelledRef.current = true;
    // a card left waiting would block the loop forever, so Stop answers it with Deny
    for (const resolve of approvalsRef.current.values()) resolve({ action: "deny", note: "stopped by the user" });
    approvalsRef.current.clear();
    // llm_cancel and cmd_run share one cancel table in Rust, so this stops a running command too
    if (requestIdRef.current) await llmCancel(requestIdRef.current);
  }, []);

  useImperativeHandle(ref, () => ({ newSession: handleNew, stop: handleStop, isRunning: () => sending }), [
    handleNew,
    handleStop,
    sending,
  ]);

  const handleSend = useCallback(
    async (content: string, display?: string) => {
      const session = state.current;
      if (!session) return;
      const userMsg: ChatMessage = { id: crypto.randomUUID(), role: "user", content, display, created_at: Date.now() };
      dispatch({ type: "append", message: userMsg });
      if (!session.title) dispatch({ type: "title", title: (display ?? content).slice(0, 60) });

      cancelledRef.current = false;
      setSending(true);

      await runAgentLoop({
        dispatch,
        providers,
        usage,
        invalid: invalidRef.current,
        pinned: session.pinned_provider,
        project,
        history: [...session.messages, userMsg],
        skills: skills.skills,
        sessionGrants: sessionGrantsRef.current,
        commandAllowlist,
        onRequestId: (id) => {
          requestIdRef.current = id;
        },
        onStreamingId: setStreamingId,
        onSwitch: (sw) => setLastSwitch({ ...sw, at: Date.now() }),
        onUsage: setUsage,
        onActiveProvider: setActiveId,
        onAllowlistChange: setCommandAllowlist,
        onPersist: persistSession,
        requestApproval,
        isCancelled: () => cancelledRef.current,
      });

      requestIdRef.current = null;
      setSending(false);
      setStreamingId(null);
      setInvalidView(new Set(invalidRef.current));
      setEditsAllowedView(sessionGrantsRef.current.editsAllowed);
      dispatch({ type: "sessions", sessions: await sessionsList() });
    },
    [commandAllowlist, dispatch, persistSession, project, providers, requestApproval, skills.skills, state.current, usage],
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
          project={project}
          onNew={handleNew}
          onOpen={handleOpen}
          onDelete={handleDelete}
          onOpenProject={handleOpenProject}
        />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {state.current ? (
          <>
            <header className="flex items-center justify-between gap-3 border-b border-border p-3">
              <div className="flex items-center gap-2 overflow-hidden">
                <h2 className="truncate font-display text-base font-semibold">{state.current.title || "New session"}</h2>
                {project && (
                  <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                    {editsAllowedView ? "Edits allowed this session" : "Mode: Ask before edits"}
                  </span>
                )}
              </div>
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
            {projectError && <p className="px-3 pt-2 text-sm text-destructive">{projectError}</p>}
            <div className="flex-1 overflow-y-auto">
              <MessageList messages={state.current.messages} streamingId={streamingId} onToolDecision={handleToolDecision} />
            </div>
            {noneAvailable?.provider === null && !sending && (
              <p className="px-3 text-sm text-muted-foreground">{noProviderMessage(noneAvailable.until)}</p>
            )}
            <Composer
              disabled={sending || noneAvailable?.provider === null}
              sending={sending}
              projectRoot={project?.root ?? null}
              skills={skills}
              onSend={handleSend}
              onStop={handleStop}
            />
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
});
