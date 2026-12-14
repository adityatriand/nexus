import { useState } from "react";
import { ChevronDown, GripVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { ProviderPatch, ProviderView, TestResult } from "@/lib/tauri";
import { llmModels, llmTest } from "@/lib/tauri";

type Props = {
  provider: ProviderView;
  isFirst: boolean;
  isLast: boolean;
  onMove: (direction: -1 | 1) => void;
  onDragStart: () => void;
  onDragOver: () => void;
  onDrop: () => void;
  onPatch: (patch: ProviderPatch) => Promise<void>;
  onRemove: () => Promise<void>;
};

function statusLabel(result: TestResult): { text: string; className: string } {
  if (result.ok) return { text: "connected", className: "text-success" };
  if (result.status === 401 || result.status === 403) return { text: "invalid key", className: "text-destructive" };
  if (result.status === 429) return { text: "rate-limited", className: "text-warning" };
  return { text: `HTTP ${result.status}`, className: "text-destructive" };
}

export function ProviderCard({ provider, isFirst, isLast, onMove, onDragStart, onDragOver, onDrop, onPatch, onRemove }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [testError, setTestError] = useState("");

  const saveKey = async () => {
    if (!keyInput.trim()) return;
    await onPatch({ api_key: keyInput });
    setKeyInput("");
  };

  const clearKey = async () => {
    setKeyInput("");
    await onPatch({ api_key: "" });
  };

  const loadModels = async () => {
    setModelsBusy(true);
    try {
      setModels(await llmModels(provider.id));
    } catch {
      setModels([]);
    } finally {
      setModelsBusy(false);
    }
  };

  const runTest = async () => {
    setTestBusy(true);
    setTestError("");
    try {
      setTestResult(await llmTest(provider.id));
    } catch (e) {
      setTestError(String(e));
    } finally {
      setTestBusy(false);
    }
  };

  const status = testResult ? statusLabel(testResult) : null;

  return (
    <article
      draggable
      onDragStart={onDragStart}
      onDragOver={(e) => {
        e.preventDefault();
        onDragOver();
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDrop();
      }}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3.5"
    >
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          aria-label={`Reorder ${provider.name} (Alt+Up/Down to move)`}
          className="shrink-0 cursor-grab text-muted-foreground active:cursor-grabbing"
          onKeyDown={(e) => {
            if (!e.altKey) return;
            if (e.key === "ArrowUp" && !isFirst) {
              e.preventDefault();
              onMove(-1);
            } else if (e.key === "ArrowDown" && !isLast) {
              e.preventDefault();
              onMove(1);
            }
          }}
        >
          <GripVertical className="size-4" />
        </button>

        <div className="flex w-44 shrink-0 flex-col">
          <span className="text-sm font-semibold">{provider.name}</span>
          <span className="text-xs text-muted-foreground">{provider.note}</span>
        </div>

        <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
          <Label htmlFor={`${provider.id}-key`} className="text-xs text-muted-foreground">
            API key
          </Label>
          <Input
            id={`${provider.id}-key`}
            type="password"
            className="h-9 font-mono text-sm"
            placeholder={provider.key_hint ?? "Paste API key"}
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            onBlur={saveKey}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveKey();
            }}
          />
        </div>

        <div className="flex w-60 shrink-0 flex-col gap-1">
          <Label htmlFor={`${provider.id}-model`} className="text-xs text-muted-foreground">
            Coding model
          </Label>
          <Combobox
            id={`${provider.id}-model`}
            aria-label={`${provider.name} coding model`}
            className="h-9 w-full"
            value={provider.model}
            onChange={(next) => void onPatch({ model: next })}
            onOpen={loadModels}
            loading={modelsBusy}
            allowCustom
            options={models.map((m) => ({ value: m, label: m }))}
            placeholder="Model id"
            emptyText="No models found. Type to use a custom id."
          />
        </div>

        {status && <span className={`shrink-0 text-xs ${status.className}`}>{status.text}</span>}
        {testError && <span className="shrink-0 text-xs text-destructive">{testError}</span>}

        <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" disabled={!provider.has_key || testBusy} onClick={runTest}>
          {testBusy ? "Testing…" : "Test"}
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-expanded={expanded}
          aria-label={expanded ? "Fewer options" : "More options"}
          className="shrink-0"
          onClick={() => setExpanded((e) => !e)}
        >
          <ChevronDown className={`size-4 transition-transform ${expanded ? "rotate-180" : ""}`} />
        </Button>
      </div>

      {expanded && (
        <div className="flex flex-wrap items-start gap-6 border-t border-border pt-3">
          <Label className="flex cursor-pointer items-center gap-2 text-sm">
            <Switch checked={provider.enabled} onCheckedChange={(checked) => void onPatch({ enabled: checked })} />
            Enabled
          </Label>
          <div className="flex flex-col gap-1">
            <Label className="flex cursor-pointer items-center gap-2 text-sm">
              <Switch checked={provider.native_tools} onCheckedChange={(checked) => void onPatch({ native_tools: checked })} />
              Native tool calls
            </Label>
            <p className="text-xs text-muted-foreground">Off = Nexus uses a text format for this model</p>
          </div>
          <div className="flex w-60 flex-col gap-1">
            <Label htmlFor={`${provider.id}-vision-model`} className="text-xs text-muted-foreground">
              Image model
            </Label>
            <Combobox
              id={`${provider.id}-vision-model`}
              aria-label={`${provider.name} image model`}
              className="h-9 w-full"
              value={provider.vision_model ?? ""}
              onChange={(next) => void onPatch({ vision_model: next || null })}
              onOpen={loadModels}
              loading={modelsBusy}
              allowCustom
              options={[{ value: "", label: "None" }, ...models.map((m) => ({ value: m, label: m }))]}
              placeholder="None"
            />
            <p className="text-xs text-muted-foreground">Used for messages with images</p>
          </div>
          {provider.has_key && (
            <Button type="button" variant="outline" size="sm" className="h-9" onClick={clearKey}>
              Clear key
            </Button>
          )}
          {provider.id.startsWith("custom-") && (
            <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setConfirmRemove(true)}>
              Remove
            </Button>
          )}
        </div>
      )}

      <Dialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {provider.name}?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">This can't be undone. The key for this provider is deleted too.</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmRemove(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={async () => {
                await onRemove();
                setConfirmRemove(false);
              }}
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
