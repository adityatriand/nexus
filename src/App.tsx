import { useCallback, useEffect, useRef, useState } from "react";
import { Splash } from "@/components/Splash";
import { WorkspacePage, type WorkspaceHandle } from "@/features/chat/WorkspacePage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { useShortcuts } from "@/lib/useShortcuts";

type Page = "workspace" | "settings";

export default function App() {
  const [splash, setSplash] = useState(true);
  const hideSplash = useCallback(() => setSplash(false), []);
  const [page, setPage] = useState<Page>("workspace");
  const [settingsSection, setSettingsSection] = useState<string | undefined>(undefined);
  // the project currently open in the workspace, mirrored here so Settings › Privacy can show it too
  const [openProject, setOpenProject] = useState<{ name: string; root: string } | null>(null);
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

  const openSettings = useCallback((section?: string) => {
    setSettingsSection(section);
    setPage("settings");
  }, []);

  useShortcuts({
    onNewSession: () => runOnWorkspace(() => workspaceRef.current?.newSession()),
    onFocusSessions: () =>
      runOnWorkspace(() => document.querySelector<HTMLButtonElement>("[data-session-button]")?.focus()),
    onOpenSettings: () => openSettings(undefined),
    onStop: () => workspaceRef.current?.stop(),
    isRunning: () => workspaceRef.current?.isRunning() ?? false,
  });

  return (
    <>
      <div className="flex h-screen overflow-hidden">
        {page === "workspace" ? (
          <WorkspacePage ref={workspaceRef} onOpenSettings={openSettings} onProjectChange={setOpenProject} />
        ) : (
          <SettingsPage section={settingsSection} onBack={() => setPage("workspace")} project={openProject} />
        )}
      </div>
      {splash && <Splash onDone={hideSplash} />}
    </>
  );
}
