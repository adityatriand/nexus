import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fsRead } from "@/lib/tauri";

type Attachment = { path: string; text: string };

type Props = {
  disabled: boolean;
  sending: boolean;
  projectRoot: string | null;
  onSend: (text: string) => void;
  onStop: () => void;
};

function relativeToRoot(path: string, root: string): string | null {
  const normalized = path.replace(/\\/g, "/");
  const normalizedRoot = root.replace(/\\/g, "/").replace(/\/$/, "");
  if (normalized !== normalizedRoot && !normalized.startsWith(`${normalizedRoot}/`)) return null;
  return normalized.slice(normalizedRoot.length).replace(/^\//, "");
}

export function Composer({ disabled, sending, projectRoot, onSend, onStop }: Props) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState("");

  const send = () => {
    if (!text.trim()) return;
    const blocks = attachments.map((a) => `\`\`\`${a.path}\n${a.text}\n\`\`\``).join("\n\n");
    onSend(blocks ? `${blocks}\n\n${text}` : text);
    setText("");
    setAttachments([]);
  };

  const addFile = async () => {
    if (!projectRoot) return;
    setAttachError("");
    const path = await open({ multiple: false, defaultPath: projectRoot });
    if (!path || Array.isArray(path)) return;
    const rel = relativeToRoot(path, projectRoot);
    if (rel === null) {
      setAttachError("Pick a file inside the project.");
      return;
    }
    try {
      const r = await fsRead(rel);
      setAttachments((prev) => [...prev, { path: rel, text: r.text }]);
    } catch (e) {
      setAttachError(String(e));
    }
  };

  return (
    <div className="flex flex-col gap-2 border-t border-border p-3">
      {attachments.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {attachments.map((a, i) => (
            <li key={a.path}>
              <details className="rounded-md border border-border bg-muted/50 px-2 py-1 text-xs">
                <summary className="flex cursor-pointer items-center gap-1 font-mono">
                  {a.path}
                  <button
                    type="button"
                    aria-label={`Remove ${a.path}`}
                    className="ml-1 size-4"
                    onClick={(e) => {
                      e.preventDefault();
                      setAttachments((prev) => prev.filter((_, j) => j !== i));
                    }}
                  >
                    <X className="size-3" />
                  </button>
                </summary>
                <pre className="mt-1 max-h-40 overflow-auto font-mono">{a.text}</pre>
              </details>
            </li>
          ))}
        </ul>
      )}
      {attachError && <p className="text-xs text-destructive">{attachError}</p>}
      <div className="flex items-end gap-2">
        <Button type="button" variant="outline" className="h-10" disabled={disabled || !projectRoot} onClick={addFile}>
          <Paperclip /> Add file
        </Button>
        <label htmlFor="composer" className="sr-only">
          Message
        </label>
        <textarea
          id="composer"
          className="min-h-10 flex-1 resize-none rounded-md border border-input bg-transparent p-3 text-sm"
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        {sending ? (
          <Button type="button" variant="outline" className="h-10" onClick={onStop}>
            Stop
          </Button>
        ) : (
          <Button type="button" className="h-10" disabled={disabled} onClick={send}>
            Send
          </Button>
        )}
      </div>
    </div>
  );
}
