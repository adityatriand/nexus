import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CodeBlock } from "@/features/chat/CodeBlock";
import type { ChatMessage } from "@/lib/tauri";

const markdownComponents = {
  code({ className, children }: { className?: string; children?: React.ReactNode }) {
    return /language-/.test(className ?? "") ? (
      <CodeBlock className={className}>{children}</CodeBlock>
    ) : (
      <code className="rounded bg-muted px-1 py-0.5 font-mono text-sm">{children}</code>
    );
  },
};

function AssistantBubble({ message, streaming }: { message: ChatMessage; streaming: boolean }) {
  return (
    <div className="flex max-w-[75ch] flex-col gap-1">
      {message.provider && (
        <span className="font-mono text-xs text-muted-foreground">
          {message.provider}
          {message.model ? ` / ${message.model}` : ""}
        </span>
      )}
      {message.switches?.map((sw, i) => (
        <span key={i} className="text-xs text-warning">{`${sw.from} busy (${sw.reason}) → next provider`}</span>
      ))}
      <div className="rounded-lg border border-border bg-card px-4 py-3 text-sm">
        <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
          {message.content}
        </Markdown>
        {streaming && <span className="animate-pulse">▍</span>}
      </div>
      {message.error && <span className="text-sm text-destructive">{message.error}</span>}
    </div>
  );
}

export function MessageList({ messages, streamingId }: { messages: ChatMessage[]; streamingId: string | null }) {
  return (
    <div className="flex flex-col gap-4 p-4">
      {messages.map((m) =>
        m.role === "user" ? (
          <div key={m.id} className="flex justify-end">
            <div className="max-w-[75ch] rounded-lg bg-primary px-4 py-3 text-sm text-primary-foreground">{m.content}</div>
          </div>
        ) : (
          <div key={m.id} className="flex justify-start">
            <AssistantBubble message={m} streaming={m.id === streamingId} />
          </div>
        ),
      )}
    </div>
  );
}
