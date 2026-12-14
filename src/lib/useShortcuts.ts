import { useEffect, useRef } from "react";

export type ShortcutActions = {
  onNewSession: () => void;
  onFocusSessions: () => void;
  onOpenSettings: () => void;
  onStop: () => void;
  isRunning: () => boolean;
};

type FocusedElement = Pick<Element, "closest" | "getAttribute">;

// Esc must not steal focus from an open dialog or a combobox's open listbox (e.g. the slash menu).
export function shouldSkipEscape(active: FocusedElement | null, defaultPrevented: boolean): boolean {
  if (defaultPrevented) return true;
  if (!active) return false;
  if (active.closest('[role="dialog"]')) return true;
  if (active.getAttribute("role") === "combobox" && active.getAttribute("aria-expanded") === "true") return true;
  return false;
}

// Registered once in App; reads the latest actions via a ref so the listener never needs to re-attach.
export function useShortcuts(actions: ShortcutActions) {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const a = actionsRef.current;
      if (e.key === "Escape") {
        if (shouldSkipEscape(document.activeElement, e.defaultPrevented)) return;
        if (a.isRunning()) a.onStop();
        return;
      }
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === "n") {
        e.preventDefault();
        a.onNewSession();
      } else if (key === "k") {
        e.preventDefault();
        a.onFocusSessions();
      } else if (e.key === ",") {
        e.preventDefault();
        a.onOpenSettings();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
