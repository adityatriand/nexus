import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowDown, History, Loader2, PanelLeft, PanelRight, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ChangesSheet } from "@/features/agent/ChangesSheet";
import type { ApprovalDecision } from "@/features/agent/ApprovalCard";
import { noProviderMessage, runAgentLoop, type TurnCommand, type TurnFile } from "@/features/agent/loop";
import { Composer, type ComposerHandle } from "@/features/chat/Composer";
import { findPath } from "@/features/chat/findPath";
import { MessageList } from "@/features/chat/MessageList";
import { RouterPanel } from "@/features/chat/RouterPanel";
import { Sidebar } from "@/features/chat/Sidebar";
import { useBatchedDispatch, useChatStore } from "@/features/chat/store";
import { ImportChatDialog } from "@/features/import/ImportChatDialog";
import { notifyIfUnfocused } from "@/features/notify/notify";
import { pick, type Usage } from "@/features/router/router";
import { useStickyScroll } from "@/lib/useStickyScroll";
import type { Checkpoint, ChatMessage, ContextFolder, DoneSummary, PrivacySettings, ProjectInfo, ProviderView, Session, SkillList, ToolCard } from "@/lib/tauri";
import {
  checkpointList,
  checkpointRevert,
  cmdRun,
  configGet,
  contextSet,
  llmCancel,
  permsGet,
  privacyGet,
  projectOpen,
  sessionDelete,
  sessionLoad,
  sessionSave,
  sessionsList,
  skillsScan,
  usageLoad,
  verifyGet,
} from "@/lib/tauri";

function newSession(): Session {
  const now = Date.now();
  return { id: crypto.randomUUID(), title: "", created_at: now, updated_at: now, pinned_provider: null, project_root: null, messages: [] };
}

const CHECK_MAX_ROUNDS = 2;
const DISMISSED_DOCS_KEY = "nexus.dismissedDocs";

function loadDismissedDocs(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISSED_DOCS_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

// Builds the end-of-turn "Done" card message from what the agent loop (and the check command) reported.
function doneMessage(
  outcome: { status: DoneSummary["status"]; reason?: string },
  files: TurnFile[],
  commands: TurnCommand[],
  check?: { command: string; ok: boolean },
): ChatMessage {
  return {
    id: crypto.randomUUID(),
    role: "assistant",
    content: "",
    created_at: Date.now(),
    done: { ...outcome, files, commands, check },
  };
}

export type WorkspaceHandle = { newSession: () => void; stop: () => void; isRunning: () => boolean };

type Props = {
  onOpenSettings: (section?: string) => void;
  onProjectChange?: (project: { name: string; root: string } | null) => void;
  // false while Settings is showing: the page stays mounted (so a running turn keeps going) but hidden
  active: boolean;
};

export const WorkspacePage = forwardRef<WorkspaceHandle, Props>(function WorkspacePage({ onOpenSettings, onProjectChange, active }, ref) {
  const { state, dispatch: rawDispatch } = useChatStore();
  const { dispatch, flush } = useBatchedDispatch(rawDispatch);
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [usage, setUsage] = useState<Usage>({});
  const [privacy, setPrivacy] = useState<PrivacySettings>({ guard: true, project: null, effective: true });
  // sendWithFallback mutates this set as it walks the chain; invalidView is the read-only copy the UI renders from
  const invalidRef = useRef<Set<string>>(new Set());
  const [invalidView, setInvalidView] = useState<Set<string>>(new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [lastSwitch, setLastSwitch] = useState<{ from: string; reason: string; at: number } | null>(null);
  const [sending, setSending] = useState(false);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const requestIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);
  const stepRef = useRef(0);
  const [status, setStatus] = useState<{ step: number; action: string } | null>(null);
  const onStatus = useCallback((action: string) => {
    if (action === "thinking") stepRef.current += 1;
    setStatus({ step: stepRef.current, action });
  }, []);
  const { ref: scrollRef, stuck: atBottom, onScroll, scrollToBottom } = useStickyScroll<HTMLDivElement>(state.current?.messages);

  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [projectError, setProjectError] = useState("");
  const [skills, setSkills] = useState<SkillList>({ skills: [], commands: [], applied: "" });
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
  const composerRef = useRef<ComposerHandle>(null);
  const [changesOpen, setChangesOpen] = useState(false);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [dismissedDocs, setDismissedDocs] = useState<Set<string>>(loadDismissedDocs);

  const currentRef = useRef<Session | null>(state.current);
  currentRef.current = state.current;
  // true once this page has been shown at least once, so re-activating it (e.g. back from Settings) doesn't redo first-load work
  const everActivatedRef = useRef(false);

  // privacy_get reflects whichever project is open in Rust state, so re-read it whenever that changes
  useEffect(() => {
    onProjectChange?.(project ? { name: project.name, root: project.root } : null);
    privacyGet()
      .then(setPrivacy)
      .catch(() => {});
  }, [project, onProjectChange]);

  const persistSession = useCallback(async () => {
    // Stream batches land on the next frame; flush them and let the commit land before the save.
    flush();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    // bump updated_at on every save so the sidebar's most-recently-active chat sorts first
    if (currentRef.current) await sessionSave({ ...currentRef.current, updated_at: Date.now() });
  }, [flush]);

  const refreshChanges = useCallback(async (sessionId?: string) => {
    const id = sessionId ?? currentRef.current?.id;
    if (!id) {
      setCheckpoints([]);
      return;
    }
    try {
      setCheckpoints(await checkpointList(id));
    } catch {
      setCheckpoints([]);
    }
  }, []);

  const requestApproval = useCallback((toolCallId: string, tool: ToolCard): Promise<ApprovalDecision> => {
    notifyIfUnfocused("Nexus needs your approval", `${tool.name} ${tool.summary}`);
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
    setCheckpoints([]);
    scrollToBottom();
  }, [dispatch, scrollToBottom]);

  const handleOpen = useCallback(
    async (id: string) => {
      const session = await sessionLoad(id);
      dispatch({ type: "open", session });
      sessionGrantsRef.current.editsAllowed = false;
      setEditsAllowedView(false);
      scrollToBottom();
      refreshChanges(session.id);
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
    [dispatch, loadSkills, refreshChanges, scrollToBottom],
  );
  const handleOpenRef = useRef(handleOpen);
  handleOpenRef.current = handleOpen;

  // Runs when the page becomes visible: always on first activation; on later ones (e.g. back from Settings) it
  // only reloads providers/perms/skills/sessions, since a usage reload mid-turn would overwrite in-memory counts.
  useEffect(() => {
    if (!active) return;
    configGet().then((c) => setProviders(c.providers));
    permsGet().then((p) => setCommandAllowlist(p.command_allowlist));
    loadSkills();
    const firstActivation = !everActivatedRef.current;
    everActivatedRef.current = true;
    if (firstActivation) usageLoad().then((u) => setUsage(u as Usage));
    sessionsList().then((sessions) => {
      dispatch({ type: "sessions", sessions });
      // reopen the last chat on launch, the same way clicking it in the Sidebar would
      if (firstActivation && !currentRef.current && sessions.length > 0) handleOpenRef.current(sessions[0].id);
    });
  }, [active, dispatch, loadSkills]);

  const handleDelete = useCallback(
    async (id: string) => {
      await sessionDelete(id);
      dispatch({ type: "sessions", sessions: await sessionsList() });
      if (state.current?.id === id) dispatch({ type: "close" });
    },
    [dispatch, state.current?.id],
  );

  const handleRename = useCallback(
    async (id: string, title: string) => {
      const session = currentRef.current?.id === id ? currentRef.current : await sessionLoad(id);
      const next = { ...session, title };
      if (currentRef.current?.id === id) {
        currentRef.current = next;
        dispatch({ type: "title", title });
      }
      await sessionSave(next);
      dispatch({ type: "sessions", sessions: await sessionsList() });
    },
    [dispatch],
  );

  const handlePinChange = useCallback(
    async (providerId: string | null) => {
      if (!state.current) return;
      dispatch({ type: "pin", providerId });
      await sessionSave({ ...state.current, pinned_provider: providerId });
    },
    [dispatch, state.current],
  );

  const handlePlanModeChange = useCallback(
    async (on: boolean) => {
      const session = currentRef.current;
      if (!session) return;
      const next = { ...session, plan_mode: on };
      dispatch({ type: "open", session: next });
      await sessionSave(next);
    },
    [dispatch],
  );

  const handleUndo = useCallback(
    // messageId is unused: the edit may now also be undone from the Done card, which isn't the tool's own
    // message, so the matching tool card is found by checkpoint id instead
    async (_messageId: string, checkpointId: number): Promise<string | null> => {
      const session = currentRef.current;
      if (!session) return "No active session";
      const results = await checkpointRevert(session.id, [checkpointId]);
      const result = results.find((r) => r.id === checkpointId);
      if (result?.ok) {
        const next = {
          ...session,
          messages: session.messages.map((m) => (m.tool?.checkpoint_id === checkpointId ? { ...m, tool: { ...m.tool, reverted: true } } : m)),
        };
        dispatch({ type: "open", session: next });
        await sessionSave(next);
      }
      await refreshChanges();
      return result?.ok ? null : (result?.error ?? "revert failed");
    },
    [dispatch, refreshChanges],
  );

  const handleRevertAll = useCallback(
    async (ids: number[]) => {
      const session = currentRef.current;
      if (!session) return [];
      const results = await checkpointRevert(session.id, ids);
      let next = session;
      for (const r of results) {
        if (!r.ok) continue;
        next = {
          ...next,
          messages: next.messages.map((m) => (m.tool && m.tool.checkpoint_id === r.id ? { ...m, tool: { ...m.tool, reverted: true } } : m)),
        };
      }
      if (next !== session) {
        dispatch({ type: "open", session: next });
        await sessionSave(next);
      }
      await refreshChanges();
      return results;
    },
    [dispatch, refreshChanges],
  );

  const handleAddDoc = useCallback(
    async (path: string) => {
      if (!project) return;
      const context = await contextSet([...project.context.map((c) => c.path), path]);
      setProject((p) => (p ? { ...p, context } : p));
    },
    [project],
  );

  const dismissDoc = useCallback((path: string) => {
    setDismissedDocs((prev) => {
      const next = new Set(prev).add(path);
      try {
        localStorage.setItem(DISMISSED_DOCS_KEY, JSON.stringify([...next]));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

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
      setCheckpoints([]);
      scrollToBottom();
      if (importedProject) loadSkills();
      await sessionSave(session);
      dispatch({ type: "sessions", sessions: await sessionsList() });
      document.getElementById("composer")?.focus();
    },
    [dispatch, loadSkills, scrollToBottom],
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

  // Runs the configured check command and shows it as a tool card; no approval, the user set this up in Settings.
  const runCheckCard = useCallback(
    async (command: string): Promise<{ ok: boolean; tail: string }> => {
      const msgId = crypto.randomUUID();
      const card: ToolCard = { name: "check", args: JSON.stringify({ command }), permission: "command", status: "ran", summary: `check · ${command}` };
      dispatch({ type: "append", message: { id: msgId, role: "tool", content: "", tool_call_id: msgId, created_at: Date.now(), tool: card } });

      const requestId = crypto.randomUUID();
      requestIdRef.current = requestId;
      let res;
      try {
        res = await cmdRun(requestId, command, undefined, (line) => dispatch({ type: "appendToolOutput", id: msgId, delta: `${line}\n` }));
      } catch (e) {
        requestIdRef.current = null;
        const text = `check failed to start: ${String(e)}`;
        dispatch({ type: "patch", id: msgId, patch: { tool: { ...card, status: "failed", summary: text } } });
        return { ok: false, tail: text };
      }
      requestIdRef.current = null;
      const ok = res.code === 0 && !res.timed_out && !res.cancelled;
      dispatch({
        type: "patch",
        id: msgId,
        patch: { tool: { ...card, status: ok ? "ran" : "failed", summary: `check · ${command} — exit ${res.code ?? "?"}`, output: res.tail } },
      });
      return { ok, tail: res.tail };
    },
    [dispatch],
  );

  // After a turn that applied ≥1 edit: run the check command, and on failure feed it back to the agent (≤2 automatic rounds).
  const runAgentAndCheck = useCallback(
    async (
      history: ChatMessage[],
      activeProject: ProjectInfo | null,
      sessionId: string,
      round: number,
      accFiles: TurnFile[] = [],
      accCommands: TurnCommand[] = [],
    ): Promise<void> => {
      const result = await runAgentLoop({
        dispatch,
        providers,
        usage,
        invalid: invalidRef.current,
        pinned: currentRef.current?.pinned_provider ?? null,
        privacyGuard: privacy.effective,
        project: activeProject,
        history,
        skills: skills.skills,
        applied: skills.applied,
        sessionGrants: sessionGrantsRef.current,
        commandAllowlist,
        sessionId,
        planMode: currentRef.current?.plan_mode ?? false,
        onRequestId: (id) => {
          requestIdRef.current = id;
        },
        onStreamingId: setStreamingId,
        onSwitch: (sw) => setLastSwitch({ ...sw, at: Date.now() }),
        onStatus,
        onUsage: setUsage,
        onActiveProvider: setActiveId,
        onAllowlistChange: setCommandAllowlist,
        onPersist: persistSession,
        requestApproval,
        isCancelled: () => cancelledRef.current,
      });
      await refreshChanges(sessionId);
      const files = [...accFiles, ...result.files];
      const commands = [...accCommands, ...result.commands];

      if (result.status === "cancelled" || !result.editsApplied) {
        const outcome =
          result.status === "cancelled"
            ? { status: "stopped" as const }
            : result.status === "no_provider"
              ? { status: "failed" as const, reason: noProviderMessage(result.until, providers.some((p) => p.has_key && p.enabled)) }
              : result.status === "step_limit"
                ? { status: "failed" as const, reason: "step limit reached" }
                : { status: "done" as const };
        dispatch({ type: "append", message: doneMessage(outcome, files, commands) });
        await persistSession();
        return;
      }
      const command = await verifyGet().catch(() => null);
      if (!command) {
        dispatch({ type: "append", message: doneMessage({ status: "done" }, files, commands) });
        await persistSession();
        return;
      }

      onStatus(`running ${command}`);
      const { ok, tail } = await runCheckCard(command);
      const check = { command, ok };
      if (ok) {
        dispatch({ type: "append", message: { id: crypto.randomUUID(), role: "assistant", content: "✓ Check passed.", created_at: Date.now() } });
        dispatch({ type: "append", message: doneMessage({ status: "done" }, files, commands, check) });
        await persistSession();
        return;
      }
      if (cancelledRef.current || round >= CHECK_MAX_ROUNDS) {
        dispatch({
          type: "append",
          message: {
            id: crypto.randomUUID(),
            role: "assistant",
            content: `Check still failing after ${round} automatic round(s). Stopping.`,
            created_at: Date.now(),
          },
        });
        dispatch({
          type: "append",
          message: doneMessage(
            {
              status: cancelledRef.current ? "stopped" : "failed",
              reason: cancelledRef.current ? undefined : `check still failing after ${round} automatic round(s)`,
            },
            files,
            commands,
            check,
          ),
        });
        await persistSession();
        return;
      }
      // currentRef is current at this point: every dispatch so far in this turn has had an await after it
      const base = currentRef.current?.messages ?? history;
      const followup: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: `The check \`${command}\` failed:\n\`\`\`\n${tail}\n\`\`\`\nFix the problems.`,
        created_at: Date.now(),
      };
      dispatch({ type: "append", message: followup });
      await persistSession();
      await runAgentAndCheck([...base, followup], activeProject, sessionId, round + 1, files, commands);
    },
    [commandAllowlist, dispatch, onStatus, persistSession, privacy.effective, providers, requestApproval, runCheckCard, skills.applied, skills.skills, usage, refreshChanges],
  );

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
      stepRef.current = 0;
      setStatus(null);
      setSending(true);
      scrollToBottom();

      await runAgentAndCheck([...session.messages, userMsg], activeProject, session.id, 1);

      requestIdRef.current = null;
      setSending(false);
      setStreamingId(null);
      setStatus(null);
      setInvalidView(new Set(invalidRef.current));
      setEditsAllowedView(sessionGrantsRef.current.editsAllowed);
      dispatch({ type: "sessions", sessions: await sessionsList() });
      notifyIfUnfocused("Nexus finished", currentRef.current?.title || "New session");
    },
    [dispatch, loadSkills, project, runAgentAndCheck, scrollToBottom, state.current],
  );

  const handleApprovePlan = useCallback(async () => {
    await handlePlanModeChange(false);
    await handleSend("Approved — carry out the plan above.");
  }, [handlePlanModeChange, handleSend]);

  const handleEditPlan = useCallback(() => {
    composerRef.current?.setText("Change the plan: ");
    composerRef.current?.focus();
  }, []);
  const handleOpenChanges = useCallback(() => setChangesOpen(true), []);

  const noneAvailable =
    state.current &&
    pick(providers, usage, Date.now(), { invalid: invalidView, tried: new Set(), pinned: state.current.pinned_provider, privacyGuard: privacy.effective });

  return (
    <div className={`flex h-full min-h-0 w-full overflow-hidden${active ? "" : " hidden"}`}>
      <aside className="hidden shrink-0 border-r border-border bg-card lg:block lg:w-60">
        <Sidebar
          sessions={state.sessions}
          currentId={state.current?.id ?? null}
          project={project}
          privacy={privacy}
          onPrivacyChange={setPrivacy}
          onNew={handleNew}
          onOpen={handleOpen}
          onDelete={handleDelete}
          onRename={handleRename}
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
            privacy={privacy}
            onPrivacyChange={setPrivacy}
            onNew={() => {
              handleNew();
              setSidebarOpen(false);
            }}
            onOpen={(id) => {
              handleOpen(id);
              setSidebarOpen(false);
            }}
            onDelete={handleDelete}
            onRename={handleRename}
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

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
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
              {checkpoints.length > 0 && (
                <Button type="button" variant="outline" size="sm" onClick={() => setChangesOpen(true)}>
                  <History /> {`Changes · ${checkpoints.filter((c) => !c.reverted).length}`}
                </Button>
              )}
              {project && (
                <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-popover px-2.5 py-1 text-xs text-muted-foreground">
                  <span className={`size-2 rounded-full ${editsAllowedView ? "bg-success" : "bg-primary"}`} />
                  {editsAllowedView ? "Edits allowed this session" : "Mode: Ask before edits"}
                </span>
              )}
              {project && !privacy.effective && (
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-2.5 py-1 text-xs text-warning">
                        <TriangleAlert className="size-3" />
                        Open project — data may be used for training
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      This project is set to Open: providers that may train on your data are allowed. Change it from the project button in the
                      sidebar, or Settings › Privacy.
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )}
            </header>
            {projectError && <p className="px-6 pt-2 text-sm text-destructive">{projectError}</p>}
            {project &&
              project.suggested_context
                .filter((path) => !dismissedDocs.has(path) && !project.context.some((c) => c.path === path))
                .map((path) => (
                  <div key={path} className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/40 px-6 py-2 text-sm">
                    <span className="flex-1">{`Found team docs for ${project.name}: ${path} — the agent reads them first.`}</span>
                    <Button type="button" size="sm" variant="outline" onClick={() => handleAddDoc(path)}>
                      Add as context
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => dismissDoc(path)}>
                      Dismiss
                    </Button>
                  </div>
                ))}
            <div className="relative min-h-0 flex-1">
              <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto">
                <div className="mx-auto w-full max-w-3xl px-4">
                  <MessageList
                    messages={state.current.messages}
                    streamingId={streamingId}
                    sending={sending}
                    onToolDecision={handleToolDecision}
                    onUndo={handleUndo}
                    onApprovePlan={handleApprovePlan}
                    onEditPlan={handleEditPlan}
                    onOpenChanges={handleOpenChanges}
                  />
                </div>
              </div>
              {!atBottom && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  aria-label="Jump to latest"
                  className="absolute bottom-4 left-1/2 -translate-x-1/2 shadow-md"
                  onClick={() => scrollToBottom("smooth")}
                >
                  <ArrowDown /> Jump to latest
                </Button>
              )}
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
            {sending && status && (
              <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 pb-1 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
                <span className="min-w-0 flex-1 truncate">{`Working · step ${status.step} · ${status.action}`}</span>
                <Button type="button" variant="ghost" size="xs" onClick={handleStop}>
                  Stop
                </Button>
              </div>
            )}
            <Composer
              ref={composerRef}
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
              planMode={state.current.plan_mode ?? false}
              onPlanModeChange={handlePlanModeChange}
            />
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Pick a session or start a new one.
          </div>
        )}
      </div>

      <aside className="hidden shrink-0 border-l border-border bg-card xl:block xl:w-72">
        <RouterPanel providers={providers} usage={usage} invalid={invalidView} activeId={activeId} lastSwitch={lastSwitch} privacyGuard={privacy.effective} />
      </aside>

      <Sheet open={routerOpen} onOpenChange={setRouterOpen}>
        <SheetContent side="right" className="w-72 p-0">
          <SheetHeader className="sr-only">
            <SheetTitle>Router</SheetTitle>
          </SheetHeader>
          <RouterPanel providers={providers} usage={usage} invalid={invalidView} activeId={activeId} lastSwitch={lastSwitch} privacyGuard={privacy.effective} />
        </SheetContent>
      </Sheet>

      <ChangesSheet open={changesOpen} onOpenChange={setChangesOpen} checkpoints={checkpoints} onRevert={handleRevertAll} />
    </div>
  );
});
