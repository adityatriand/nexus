import { memo, useState } from "react";
import { ChevronDown, ChevronRight, Lock } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { ApprovalDecision } from "@/features/agent/ApprovalCard";
import { DoneCard } from "@/features/agent/DoneCard";
import { ToolCard } from "@/features/agent/ToolCard";
import { summarizeSteps } from "@/features/agent/toolSummary";
import { CodeBlock } from "@/features/chat/CodeBlock";
import type { ChatMessage } from "@/lib/tauri";

// A hast element's class attribute comes back as a string[]; join it for the CodeBlock/language-* check.
type HastNode = { type?: string; tagName?: string; value?: string; properties?: { className?: string[] }; children?: HastNode[] };

function nodeText(node?: HastNode): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(nodeText).join("");
}

const markdownComponents = {
  // a link would navigate the app window away and drop pending approvals; show the URL instead
  a({ href, children }: { href?: string; children?: React.ReactNode }) {
    return (
      <a href={href} title={href} onClick={(e) => e.preventDefault()} className="text-primary underline">
        {children}
      </a>
    );
  },
  // every fenced block (language or not) is a <pre><code> pair; read the raw text straight from the
  // AST so a block with no language never falls through to the striped inline style below.
  pre({ node }: { node?: HastNode }) {
    const codeNode = node?.children?.find((c) => c.tagName === "code");
    const className = codeNode?.properties?.className?.join(" ");
    return <CodeBlock className={className}>{nodeText(codeNode)}</CodeBlock>;
  },
  code({ children }: { children?: React.ReactNode }) {
    return <code className="rounded bg-muted px-1 py-0.5 font-mono text-sm">{children}</code>;
  },
  table({ children }: { children?: React.ReactNode }) {
    return (
      <div className="overflow-x-auto">
        <table>{children}</table>
      </div>
    );
  },
};

// A typed slash command keeps its "/name" highlighted, same as the composer.
function UserContent({ display }: { display: string }) {
  const firstSpace = display.indexOf(" ");
  if (!display.startsWith("/") || firstSpace === -1) return <>{display}</>;
  return (
    <>
      <span className="font-mono text-primary">{display.slice(0, firstSpace)}</span>
      {display.slice(firstSpace)}
    </>
  );
}

const AssistantBubble = memo(function AssistantBubble({
  message,
  streaming,
  showPlanActions,
  onApprovePlan,
  onEditPlan,
}: {
  message: ChatMessage;
  streaming: boolean;
  showPlanActions: boolean;
  onApprovePlan?: () => void;
  onEditPlan?: () => void;
}) {
  return (
    <div className="flex max-w-[75ch] flex-col gap-1">
      {message.provider && (message.content.trim() || message.error || streaming) && (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">Nexus</span>
          <span>·</span>
          <span className="font-mono">
            {message.provider}
            {message.model ? ` / ${message.model}` : ""}
          </span>
        </span>
      )}
      {message.switches?.map((sw, i) => (
        <span key={i} className="text-xs text-warning">{`${sw.from}: ${sw.reason}${sw.to ? ` → ${sw.to}` : ""}`}</span>
      ))}
      {(message.content.trim() || streaming) && (
        <div className="markdown text-sm leading-relaxed">
          {message.content.trim() && (
            <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
              {message.content}
            </Markdown>
          )}
          {streaming && <span className="animate-pulse">▍</span>}
        </div>
      )}
      {message.error && <span className="text-sm text-destructive">{message.error}</span>}
      {!!message.redacted && (
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Lock className="size-3" />
          {`${message.redacted} secret(s) were redacted before sending`}
        </span>
      )}
      {showPlanActions && (
        <div className="flex gap-2 pt-1">
          <Button type="button" size="sm" onClick={onApprovePlan}>
            Approve plan
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onEditPlan}>
            Edit plan
          </Button>
        </div>
      )}
    </div>
  );
});

type Props = {
  messages: ChatMessage[];
  streamingId: string | null;
  sending: boolean;
  onToolDecision?: (toolCallId: string, decision: ApprovalDecision) => void;
  onUndo?: (messageId: string, checkpointId: number) => Promise<string | null>;
  onApprovePlan?: () => void;
  onEditPlan?: () => void;
  onOpenChanges?: () => void;
};

type Item = { kind: "single"; message: ChatMessage } | { kind: "group"; id: string; messages: ChatMessage[] };

// Empty or whitespace-only assistant rows draw a provider label and nothing else. They also sit
// between tool results and would split one turn into a stack of separate cards.
export function isHiddenToolTurn(message: ChatMessage, streamingId: string | null): boolean {
  return (
    message.role === "assistant" &&
    !message.content.trim() &&
    !message.error &&
    !message.done &&
    !message.plan &&
    !message.switches?.length &&
    message.id !== streamingId
  );
}

// Consecutive finished (not pending) tool messages collapse into one group; a pending approval, or a
// lone tool call, stays its own item so it still gets full attention.
export function groupMessages(messages: ChatMessage[], streamingId: string | null = null): Item[] {
  const items: Item[] = [];
  let group: ChatMessage[] = [];
  const flushGroup = () => {
    if (group.length > 1) items.push({ kind: "group", id: group[0].id, messages: group });
    else if (group.length === 1) items.push({ kind: "single", message: group[0] });
    group = [];
  };
  for (const m of messages) {
    if (isHiddenToolTurn(m, streamingId)) continue;
    if (m.role === "tool" && m.tool && m.tool.status !== "pending") {
      group.push(m);
    } else {
      flushGroup();
      items.push({ kind: "single", message: m });
    }
  }
  flushGroup();
  return items;
}

export const MessageList = memo(function MessageList({ messages, streamingId, sending, onToolDecision, onUndo, onApprovePlan, onEditPlan, onOpenChanges }: Props) {
  const [openImage, setOpenImage] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const lastId = messages[messages.length - 1]?.id;
  const items = groupMessages(messages, streamingId);

  return (
    <div className="flex flex-col gap-4 p-4 pb-16">
      {items.map((item, itemIndex) => {
        if (item.kind === "group") {
          const expanded = expandedGroups[item.id] ?? (sending && itemIndex === items.length - 1);
          return (
            <div key={item.id} className="flex justify-start">
              <div className="flex max-w-[75ch] flex-1 flex-col gap-1.5">
                <button
                  type="button"
                  className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
                  onClick={() => setExpandedGroups((prev) => ({ ...prev, [item.id]: !expanded }))}
                >
                  {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  {summarizeSteps(item.messages.map((m) => m.tool!))}
                </button>
                {expanded && item.messages.map((m) => <ToolCard key={m.id} message={m} onDecision={onToolDecision} onUndo={onUndo} />)}
              </div>
            </div>
          );
        }
        const m = item.message;
        if (m.role === "user") {
          return (
            <div key={m.id} className="flex flex-col items-end gap-1.5">
              {m.images && m.images.length > 0 && (
                <ul className="flex flex-wrap justify-end gap-2">
                  {m.images.map((src, i) => (
                    <li key={i}>
                      <button type="button" onClick={() => setOpenImage(src)}>
                        <img src={src} alt="" className="size-16 rounded-md border border-border object-cover" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="max-w-[75ch] rounded-xl rounded-br-sm bg-[#1F2A44] px-4 py-3 text-sm break-words whitespace-pre-wrap text-foreground">
                {m.display ? (
                  <details className="markdown">
                    <summary className="cursor-pointer">
                      <UserContent display={m.display} />
                    </summary>
                    <pre className="mt-2 max-h-60 overflow-auto font-mono text-xs whitespace-pre-wrap">{m.content}</pre>
                  </details>
                ) : (
                  m.content
                )}
              </div>
            </div>
          );
        }
        if (m.role === "tool") {
          return (
            <div key={m.id} className="flex justify-start">
              <div className="max-w-[75ch] flex-1">
                <ToolCard message={m} onDecision={onToolDecision} onUndo={onUndo} />
              </div>
            </div>
          );
        }
        if (m.done) {
          return (
            <div key={m.id} className="flex justify-start">
              <DoneCard messageId={m.id} done={m.done} onUndo={onUndo} onOpenChanges={onOpenChanges ?? (() => {})} />
            </div>
          );
        }
        if (isHiddenToolTurn(m, streamingId)) return null;
        return (
          <div key={m.id} className="flex justify-start">
            <AssistantBubble
              message={m}
              streaming={m.id === streamingId}
              showPlanActions={Boolean(m.plan) && m.id === lastId && m.id !== streamingId}
              onApprovePlan={onApprovePlan}
              onEditPlan={onEditPlan}
            />
          </div>
        );
      })}

      <Dialog open={openImage !== null} onOpenChange={(open) => !open && setOpenImage(null)}>
        <DialogContent className="sm:max-w-3xl">
          <DialogTitle className="sr-only">Image</DialogTitle>
          {openImage && <img src={openImage} alt="" className="max-h-[80vh] w-full rounded-md object-contain" />}
        </DialogContent>
      </Dialog>
    </div>
  );
});
