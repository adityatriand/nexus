import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

export function CodeBlock({ className, children }: { className?: string; children: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const code = String(children).replace(/\n$/, "");
  const language = /language-(\w+)/.exec(className ?? "")?.[1];

  const copy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="relative my-2 overflow-x-auto rounded-md border border-border bg-card">
      {language && <div className="border-b border-border px-3.5 py-1.5 font-mono text-xs text-muted-foreground">{language}</div>}
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Copy code" className="absolute top-1 right-1" onClick={copy}>
        {copied ? <Check className="text-success" /> : <Copy />}
      </Button>
      <pre className="py-3 pr-10 pl-3.5 font-mono text-sm">
        <code>{code}</code>
      </pre>
    </div>
  );
}
