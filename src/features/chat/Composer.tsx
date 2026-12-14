import { useId, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { expandCommand, parseSlash } from "@/features/skills/slash";
import { SlashMenu } from "@/features/skills/SlashMenu";
import type { SkillList, SkillMeta } from "@/lib/tauri";
import { fsRead, skillsRead } from "@/lib/tauri";

type Attachment = { path: string; text: string };

type Props = {
  disabled: boolean;
  sending: boolean;
  projectRoot: string | null;
  skills: SkillList;
  onSend: (content: string, display?: string) => void;
  onStop: () => void;
};

function relativeToRoot(path: string, root: string): string | null {
  const normalized = path.replace(/\\/g, "/");
  const normalizedRoot = root.replace(/\\/g, "/").replace(/\/$/, "");
  if (normalized !== normalizedRoot && !normalized.startsWith(`${normalizedRoot}/`)) return null;
  return normalized.slice(normalizedRoot.length).replace(/^\//, "");
}

// Only while the cursor sits in the first word, e.g. "/fi|x rest" but not "/fix rest|".
function slashPrefix(text: string, cursor: number): string | null {
  if (!text.startsWith("/")) return null;
  const firstSpace = text.indexOf(" ");
  const firstWordEnd = firstSpace === -1 ? text.length : firstSpace;
  if (cursor > firstWordEnd) return null;
  return text.slice(1, firstWordEnd);
}

function filterItems(skills: SkillList, prefix: string): SkillMeta[] {
  const q = prefix.toLowerCase();
  const match = (s: SkillMeta) => s.name.toLowerCase().includes(q);
  return [...skills.commands.filter(match), ...skills.skills.filter(match)];
}

// Expands a typed "/name args" into what the model should see; unknown names go through as typed.
async function expandForSend(typed: string, skills: SkillList): Promise<{ content: string; display?: string }> {
  const parsed = parseSlash(typed);
  if (!parsed) return { content: typed };
  const command = skills.commands.find((c) => c.name === parsed.name);
  const skill = !command ? skills.skills.find((s) => s.name === parsed.name) : undefined;
  const match = command ?? skill;
  if (!match) return { content: typed };
  try {
    const body = await skillsRead(match.id);
    if (command) return { content: expandCommand(body, parsed.args), display: typed };
    const intro = `Use the "${match.name}" skill${parsed.args ? ` for: ${parsed.args}` : ""}.`;
    return { content: `${intro}\n\n<skill instructions>\n${body}\n</skill instructions>`, display: typed };
  } catch {
    return { content: typed };
  }
}

export function Composer({ disabled, sending, projectRoot, skills, onSend, onStop }: Props) {
  const [text, setText] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState("");
  const menuId = useId();

  const prefix = slashPrefix(text, cursorPos);
  const menuItems = dismissed || prefix === null ? [] : filterItems(skills, prefix);
  const menuOpen = menuItems.length > 0;
  const clampedActive = Math.min(activeIndex, menuItems.length - 1);

  const pickItem = (item: SkillMeta) => {
    const firstSpace = text.indexOf(" ");
    const rest = firstSpace === -1 ? " " : text.slice(firstSpace);
    const next = `/${item.name}${rest}`;
    setText(next);
    setCursorPos(next.length);
    setActiveIndex(0);
  };

  const send = async () => {
    if (!text.trim()) return;
    const typed = text;
    const atts = attachments;
    setText("");
    setCursorPos(0);
    setAttachments([]);
    const { content, display } = await expandForSend(typed, skills);
    const blocks = atts.map((a) => `\`\`\`${a.path}\n${a.text}\n\`\`\``).join("\n\n");
    onSend(blocks ? `${blocks}\n\n${content}` : content, display);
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
      {menuOpen && <SlashMenu id={menuId} items={menuItems} activeIndex={clampedActive} onPick={pickItem} />}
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
          role="combobox"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          aria-activedescendant={menuOpen ? `${menuId}-${clampedActive}` : undefined}
          aria-autocomplete="list"
          onChange={(e) => {
            setText(e.target.value);
            setCursorPos(e.target.selectionStart ?? e.target.value.length);
            setDismissed(false);
            setActiveIndex(0);
          }}
          onSelect={(e) => setCursorPos(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={(e) => {
            if (menuOpen) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((i) => (i + 1) % menuItems.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((i) => (i - 1 + menuItems.length) % menuItems.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pickItem(menuItems[clampedActive]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissed(true);
                return;
              }
            }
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
