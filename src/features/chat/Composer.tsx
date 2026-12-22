import { forwardRef, useId, useImperativeHandle, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowUp, ListPlus, Paperclip, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { estimateTokens } from "@/features/agent/compact";
import { dataUrlBytes, MAX_ENCODED_BYTES, MAX_IMAGES, outputFormat, targetSize } from "@/features/chat/imageAttach";
import { pick, type Usage } from "@/features/router/router";
import { expandCommand, parseSlash } from "@/features/skills/slash";
import { SlashMenu } from "@/features/skills/SlashMenu";
import type { ChatMessage, ProviderView, SkillList, SkillMeta } from "@/lib/tauri";
import { fsRead, skillsRead } from "@/lib/tauri";

type Attachment = { path: string; text: string };

type Props = {
  disabled: boolean;
  sending: boolean;
  projectRoot: string | null;
  skills: SkillList;
  messages: ChatMessage[];
  providers: ProviderView[];
  usage: Usage;
  invalid: Set<string>;
  pinnedProvider: string | null;
  onPinChange: (providerId: string | null) => void;
  onSend: (content: string, display?: string, images?: string[]) => void;
  onStop: () => void;
  planMode: boolean;
  onPlanModeChange: (on: boolean) => void;
};

export type ComposerHandle = { setText: (text: string) => void; focus: () => void };

// Draws the image onto a canvas so the longest side is within the model's limit, then re-encodes it.
async function downscaleImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const { width, height } = targetSize(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't resize images.");
  ctx.drawImage(bitmap, 0, 0, width, height);
  const { mime, quality } = outputFormat(file.type === "image/png", file.size);
  return canvas.toDataURL(mime, quality);
}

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
  const match = (s: SkillMeta) => s.enabled && s.name.toLowerCase().includes(q);
  return [...skills.commands.filter(match), ...skills.skills.filter(match)];
}

// Expands a typed "/name args" into what the model should see; unknown names go through as typed.
async function expandForSend(typed: string, skills: SkillList): Promise<{ content: string; display?: string }> {
  const parsed = parseSlash(typed);
  if (!parsed) return { content: typed };
  const command = skills.commands.find((c) => c.enabled && c.name === parsed.name);
  const skill = !command ? skills.skills.find((s) => s.enabled && s.name === parsed.name) : undefined;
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

function formatK(n: number): string {
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(1)}k`;
}

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  {
    disabled,
    sending,
    projectRoot,
    skills,
    messages,
    providers,
    usage,
    invalid,
    pinnedProvider,
    onPinChange,
    onSend,
    onStop,
    planMode,
    onPlanModeChange,
  },
  ref,
) {
  const [text, setText] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [imageError, setImageError] = useState("");
  const menuId = useId();
  const planModeId = useId();

  useImperativeHandle(
    ref,
    () => ({
      setText: (t: string) => {
        setText(t);
        setCursorPos(t.length);
      },
      focus: () => document.getElementById("composer")?.focus(),
    }),
    [],
  );

  const prefix = slashPrefix(text, cursorPos);
  const menuItems = dismissed || prefix === null ? [] : filterItems(skills, prefix);
  const menuOpen = menuItems.length > 0;
  const clampedActive = Math.min(activeIndex, menuItems.length - 1);

  const providersWithKeys = providers.filter((p) => p.has_key);
  const modelOptions = [
    { value: "", label: "Auto (router)" },
    ...providersWithKeys.map((p) => ({ value: p.id, label: p.name, hint: p.model })),
  ];

  const firstAvailable = pick(providers, usage, Date.now(), { invalid, tried: new Set(), pinned: null });
  const contextTokens = firstAvailable.provider?.context_tokens ?? providers[0]?.context_tokens ?? 32000;
  const usedTokens = useMemo(
    () => estimateTokens([...messages.map((m) => ({ content: m.content })), { content: text }]),
    [messages, text],
  );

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
    const sentImages = images;
    setText("");
    setCursorPos(0);
    setAttachments([]);
    setImages([]);
    const { content, display } = await expandForSend(typed, skills);
    const blocks = atts.map((a) => `\`\`\`${a.path}\n${a.text}\n\`\`\``).join("\n\n");
    onSend(blocks ? `${blocks}\n\n${content}` : content, display, sentImages.length > 0 ? sentImages : undefined);
  };

  const addImage = async (file: File) => {
    if (!file.type.startsWith("image/")) return;
    if (images.length >= MAX_IMAGES) {
      setImageError(`Up to ${MAX_IMAGES} images per message.`);
      return;
    }
    try {
      const dataUrl = await downscaleImage(file);
      if (dataUrlBytes(dataUrl) > MAX_ENCODED_BYTES) {
        setImageError("That image is still over 5 MB after encoding.");
        return;
      }
      setImageError("");
      setImages((prev) => [...prev, dataUrl]);
    } catch (e) {
      setImageError(String(e));
    }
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
    <div className="mx-auto w-full max-w-3xl px-4 py-3">
      {attachments.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-2">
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
      {attachError && <p className="mb-2 text-xs text-destructive">{attachError}</p>}
      {imageError && <p className="mb-2 text-xs text-destructive">{imageError}</p>}

      <div
        className="flex flex-col gap-2.5 rounded-xl border border-input bg-card p-3"
        onDragOver={(e) => {
          if ([...e.dataTransfer.items].some((i) => i.kind === "file")) e.preventDefault();
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
          if (files.length === 0) return;
          e.preventDefault();
          files.forEach(addImage);
        }}
      >
        {menuOpen && <SlashMenu id={menuId} items={menuItems} activeIndex={clampedActive} onPick={pickItem} />}
        {images.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {images.map((src, i) => (
              <li key={i} className="relative">
                <img src={src} alt="" className="size-16 rounded-md border border-border object-cover" />
                <button
                  type="button"
                  aria-label={`Remove image ${i + 1}`}
                  className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full bg-background"
                  onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <label htmlFor="composer" className="sr-only">
          Message Nexus
        </label>
        <Textarea
          id="composer"
          rows={2}
          placeholder={sending ? "Type the next task — it runs after this one" : "Ask about this repo, or type /brief to keep the turn small"}
          className="min-h-10 resize-none border-0 bg-transparent p-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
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
          onPaste={(e) => {
            const files = [...e.clipboardData.items]
              .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
              .map((i) => i.getAsFile())
              .filter((f): f is File => f !== null);
            if (files.length === 0) return;
            e.preventDefault();
            files.forEach(addImage);
          }}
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
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 bg-popover text-xs"
            disabled={disabled || !projectRoot}
            onClick={addFile}
          >
            <Paperclip /> Add file
          </Button>
          <Combobox
            className="h-8 w-auto bg-popover text-xs"
            aria-label="Pin provider"
            prefix="Model:"
            value={pinnedProvider ?? ""}
            onChange={(next) => onPinChange(next || null)}
            options={modelOptions}
            placeholder="Auto (router)"
          />
          <div className="flex items-center gap-1.5">
            <Switch id={planModeId} size="sm" checked={planMode} onCheckedChange={onPlanModeChange} />
            <Label htmlFor={planModeId} className="text-xs text-muted-foreground">
              Plan first
            </Label>
          </div>
          <span className="text-xs text-muted-foreground">{`Context ${formatK(usedTokens)} / ${formatK(contextTokens)}`}</span>
          {sending && text.trim() && (
            <Button type="button" size="icon-lg" variant="outline" className="ml-auto rounded-lg" aria-label="Queue task" title="Queue (Enter)" onClick={send}>
              <ListPlus />
            </Button>
          )}
          {sending ? (
            <Button
              type="button"
              size="icon-lg"
              variant="outline"
              className={`rounded-lg ${text.trim() ? "" : "ml-auto"}`}
              aria-label="Stop"
              onClick={onStop}
            >
              <Square className="fill-current" />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-lg"
              className="ml-auto rounded-lg"
              aria-label="Send"
              disabled={disabled || !text.trim()}
              onClick={send}
            >
              <ArrowUp />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
});
