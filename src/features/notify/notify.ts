// macOS notifications for events the user may have missed while the window wasn't focused.
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";

let askedOnce = false;

async function ensurePermission(): Promise<boolean> {
  try {
    let granted = await isPermissionGranted();
    if (!granted && !askedOnce) {
      askedOnce = true;
      granted = (await requestPermission()) === "granted";
    }
    return granted;
  } catch {
    return false;
  }
}

export async function notifyIfUnfocused(title: string, body: string): Promise<void> {
  if (!document.hidden && document.hasFocus()) return;
  try {
    if (!(await ensurePermission())) return;
    sendNotification({ title, body });
  } catch {
    // never throw if denied or unsupported
  }
}
