// macOS notifications for events the user may have missed while the window wasn't focused.
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { soundPlay } from "@/lib/tauri";

type Sound = "done" | "attention";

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

export async function notifyIfUnfocused(title: string, body: string, sound: Sound = "done"): Promise<void> {
  if (!document.hidden && document.hasFocus()) return;
  await notify(title, body, sound);
}

// Away mode: the window may be focused with nobody in front of it, so always notify.
// The banner is silent; the Nexus sound plays from the app so it is the same in dev and in the DMG.
export async function notify(title: string, body: string, sound: Sound = "done"): Promise<void> {
  try {
    if (!(await ensurePermission())) return;
    sendNotification({ title, body });
    void soundPlay(sound).catch(() => {});
  } catch {
    // never throw if denied or unsupported
  }
}
