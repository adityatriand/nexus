import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { PanelLeft, PanelRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { ApprovalDecision } from "@/features/agent/ApprovalCard";
import { noProviderMessage, runAgentLoop } from "@/features/agent/loop";
import { Composer } from "@/features/chat/Composer";
import { findPath } from "@/features/chat/findPath";
import { MessageList } from "@/features/chat/MessageList";
import { RouterPanel } from "@/features/chat/RouterPanel";
import { Sidebar } from "@/features/chat/Sidebar";
import { useChatStore } from "@/features/chat/store";
import { ImportChatDialog } from "@/features/import/ImportChatDialog";
import { pick, type Usage } from "@/features/router/router";
import type { ChatMessage, ContextFolder, ProjectInfo, ProviderView, Session, SkillList } from "@/lib/tauri";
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

type Props = { onOpenSettings: (section?: string) => void };

export const WorkspacePage = forwardRef<WorkspaceHandle, Props>(function WorkspacePage({ onOpenSettings }, ref) {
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
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [routerOpen, setRouterOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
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

  const handleContextChange = useCallback((context: ContextFolder[]) => {
    setProject((p) => (p ? { ...p, context } : p));
  }, []);

  const handleImportContinue = useCallback(
    async (session: Session, importedProject: ProjectInfo | null) => {
      dispatch({ type: "open", session });
      setProject(importedProject);
      setProjectError("");
      sessionGrantsRef.current.editsAllowed = false;
      setEditsAllowedView(false);
      if (importedProject) loadSkills();
      await sessionSave(session);
      dispatch({ type: "sessions", sessions: await sessionsList() });
      document.getElementById("composer")?.focus();
    },
    [dispatch, loadSkills],
  );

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
    async (content: string, display?: string, images?: string[]) => {
      const session = state.current;
      if (!session) return;
      const userMsg: ChatMessage = { id: crypto.randomUUID(), role: "user", content, display, images, created_at: Date.now() };
      dispatch({ type: "append", message: userMsg });
      if (!session.title) dispatch({ type: "title", title: (display ?? content).slice(0, 60) });

      // No project open: a pasted absolute path opens one, instead of letting the model guess at it
      let activeProject = project;
      if (!activeProject) {
        const path = findPath(content);
        if (path) {
          try {
            const info = await projectOpen(path);
            activeProject = info;
            setProject(info);
            setProjectError("");
            loadSkills();
            const next = { ...session, project_root: info.root, messages: [...session.messages, userMsg] };
            dispatch({ type: "open", session: next });
            await sessionSave(next);
            dispatch({
              type: "append",
              message: { id: crypto.randomUUID(), role: "assistant", content: `> Opened project ${info.name} (${info.root})`, created_at: Date.now() },
            });
          } catch (e) {
            dispatch({
              type: "append",
              message: { id: crypto.randomUUID(), role: "assistant", content: `> Could not open ${path}: ${String(e)}`, created_at: Date.now() },
            });
          }
        }
      }

      cancelledRef.current = false;
      setSending(true);

      await runAgentLoop({
        dispatch,
        providers,
        usage,
        invalid: invalidRef.current,
        pinned: session.pinned_provider,
        project: activeProject,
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
    [commandAllowlist, dispatch, loadSkills, persistSession, project, providers, requestApproval, skills.skills, state.current, usage],
  );

  const noneAvailable =
    state.current && pick(providers, usage, Date.now(), { invalid: invalidView, tried: new Set(), pinned: state.current.pinned_provider });

  return (
    <div className="flex h-full w-full">
      <aside className="hidden shrink-0 border-r border-border bg-card lg:block lg:w-60">
        <Sidebar
          sessions={state.sessions}
          currentId={state.current?.id ?? null}
          project={project}
          onNew={handleNew}
          onOpen={handleOpen}
          onDelete={handleDelete}
          onOpenProject={handleOpenProject}
          onOpenSettings={onOpenSettings}
          onImportChat={() => setImportOpen(true)}
          onContextChange={handleContextChange}
        />
      </aside>

      <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <SheetContent side="left" className="w-72 p-0">
          <SheetHeader className="sr-only">
            <SheetTitle>Sessions</SheetTitle>
          </SheetHeader>
          <Sidebar
            sessions={state.sessions}
            currentId={state.current?.id ?? null}
            project={project}
            onNew={() => {
              handleNew();
              setSidebarOpen(false);
            }}
            onOpen={(id) => {
              handleOpen(id);
              setSidebarOpen(false);
            }}
            onDelete={handleDelete}
            onOpenProject={handleOpenProject}
            onOpenSettings={onOpenSettings}
            onImportChat={() => {
              setImportOpen(true);
              setSidebarOpen(false);
            }}
            onContextChange={handleContextChange}
          />
        </SheetContent>
      </Sheet>

      <ImportChatDialog open={importOpen} onOpenChange={setImportOpen} onContinue={handleImportContinue} />

      <div className="flex min-w-0 flex-1 flex-col">
        <div data-tauri-drag-region className="flex h-9 shrink-0 items-center gap-1 px-1">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Show sessions" className="lg:hidden" onClick={() => setSidebarOpen(true)}>
            <PanelLeft />
          </Button>
          <div className="flex-1" />
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Show router" className="xl:hidden" onClick={() => setRouterOpen(true)}>
            <PanelRight />
          </Button>
        </div>
        {state.current ? (
          <>
            <header className="flex flex-wrap items-center gap-3 border-b border-border px-6 py-3.5">
              <h2 className="flex-1 truncate font-display text-base font-semibold">{state.current.title || "New session"}</h2>
              {project && (
                <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-popover px-2.5 py-1 text-xs text-muted-foreground">
                  <span className={`size-2 rounded-full ${editsAllowedView ? "bg-success" : "bg-primary"}`} />
                  {editsAllowedView ? "Edits allowed this session" : "Mode: Ask before edits"}
                </span>
              )}
            </header>
            {projectError && <p className="px-6 pt-2 text-sm text-destructive">{projectError}</p>}
            <div className="flex-1 overflow-y-auto">
              <div className="mx-auto w-full max-w-3xl px-4">
                <MessageList messages={state.current.messages} streamingId={streamingId} onToolDecision={handleToolDecision} />
              </div>
            </div>
            {noneAvailable?.provider === null && !sending && (
              <p className="px-6 text-sm text-muted-foreground">{noProviderMessage(noneAvailable.until)}</p>
            )}
            {!project && (
              <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 text-sm text-muted-foreground">
                <span className="flex-1">No project open — Nexus can only chat. Open a project or paste a folder path so it can read your code.</span>
                <Button type="button" variant="outline" size="sm" onClick={handleOpenProject}>
                  Open project
                </Button>
              </div>
            )}
            <Composer
              disabled={sending || noneAvailable?.provider === null}
              sending={sending}
              projectRoot={project?.root ?? null}
              skills={skills}
              messages={state.current.messages}
              providers={providers}
              usage={usage}
              invalid={invalidView}
              pinnedProvider={state.current.pinned_provider}
              onPinChange={handlePinChange}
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

      <aside className="hidden shrink-0 border-l border-border bg-card xl:block xl:w-72">
        <RouterPanel providers={providers} usage={usage} invalid={invalidView} activeId={activeId} lastSwitch={lastSwitch} />
      </aside>

      <Sheet open={routerOpen} onOpenChange={setRouterOpen}>
        <SheetContent side="right" className="w-72 p-0">
          <SheetHeader className="sr-only">
            <SheetTitle>Router</SheetTitle>
          </SheetHeader>
          <RouterPanel providers={providers} usage={usage} invalid={invalidView} activeId={activeId} lastSwitch={lastSwitch} />
        </SheetContent>
      </Sheet>
    </div>
  );
});
