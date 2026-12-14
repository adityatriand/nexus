import { useCallback, useEffect, useRef, useState } from "react";
import { Splash } from "@/components/Splash";
import { WorkspacePage, type WorkspaceHandle } from "@/features/chat/WorkspacePage";
import { ProvidersPage } from "@/features/providers/ProvidersPage";
import { PermissionsPage } from "@/features/settings/PermissionsPage";
import { SkillsPage } from "@/features/skills/SkillsPage";
import { useShortcuts } from "@/lib/useShortcuts";

type Page = "workspace" | "providers" | "permissions" | "skills";

export default function App() {
  const [splash, setSplash] = useState(true);
  const hideSplash = useCallback(() => setSplash(false), []);
  const [page, setPage] = useState<Page>("workspace");
  const workspaceRef = useRef<WorkspaceHandle>(null);
  // ⌘N / ⌘K must work from any page: stash the action and run it once Workspace has mounted
  const pendingActionRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (page !== "workspace" || !pendingActionRef.current) return;
    pendingActionRef.current();
    pendingActionRef.current = null;
  }, [page]);

  const runOnWorkspace = useCallback(
    (action: () => void) => {
      if (page === "workspace") action();
      else {
        pendingActionRef.current = action;
        setPage("workspace");
      }
    },
    [page],
  );

  useShortcuts({
    onNewSession: () => runOnWorkspace(() => workspaceRef.current?.newSession()),
    onFocusSessions: () =>
      runOnWorkspace(() => document.querySelector<HTMLButtonElement>("[data-session-button]")?.focus()),
    onOpenSettings: () => setPage("providers"),
    onStop: () => workspaceRef.current?.stop(),
    isRunning: () => workspaceRef.current?.isRunning() ?? false,
  });

  return (
    <>
      <div className="flex h-screen overflow-hidden">
        <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-card">
          {/* top strip is the macOS overlay title bar area: keep content clear of the traffic lights */}
          <div data-tauri-drag-region className="flex items-center gap-2 px-4 pt-[28px] pb-3">
            <img src="/nexus-mark.svg" alt="" width={24} height={24} />
            <span className="font-display text-lg font-semibold tracking-wide">nexus</span>
          </div>
          <nav aria-label="Primary" className="flex flex-col gap-1 px-2">
            <button
              type="button"
              aria-current={page === "workspace" ? "page" : undefined}
              onClick={() => setPage("workspace")}
              className={`flex h-10 items-center rounded-md px-3 text-left text-sm ${
                page === "workspace" ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground"
              }`}
            >
              Workspace
            </button>
            <button
              type="button"
              aria-current={page === "providers" ? "page" : undefined}
              onClick={() => setPage("providers")}
              className={`flex h-10 items-center rounded-md px-3 text-left text-sm ${
                page === "providers" ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground"
              }`}
            >
              Providers
            </button>
            <button
              type="button"
              aria-current={page === "permissions" ? "page" : undefined}
              onClick={() => setPage("permissions")}
              className={`flex h-10 items-center rounded-md px-3 text-left text-sm ${
                page === "permissions" ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground"
              }`}
            >
              Permissions
            </button>
            <button
              type="button"
              aria-current={page === "skills" ? "page" : undefined}
              onClick={() => setPage("skills")}
              className={`flex h-10 items-center rounded-md px-3 text-left text-sm ${
                page === "skills" ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground"
              }`}
            >
              Skills & commands
            </button>
          </nav>
        </aside>
        <div className="flex flex-1 flex-col overflow-hidden">
          <div data-tauri-drag-region className="h-[28px] shrink-0" />
          <main className={`flex-1 ${page === "workspace" ? "overflow-hidden" : "overflow-y-auto"}`}>
            {page === "workspace" && <WorkspacePage ref={workspaceRef} />}
            {page === "providers" && <ProvidersPage />}
            {page === "permissions" && <PermissionsPage />}
            {page === "skills" && <SkillsPage />}
          </main>
        </div>
      </div>
      {splash && <Splash onDone={hideSplash} />}
    </>
  );
}
