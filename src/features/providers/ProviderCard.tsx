import { useEffect, useState } from "react";
import { ChevronDown, GripVertical, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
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

function KeyStatus({ result }: { result: TestResult | string }) {
  const { text, className } = typeof result === "string" ? { text: "error", className: "text-destructive" } : statusLabel(result);
  return (
    <span className={`shrink-0 font-sans text-xs ${className}`} title={typeof result === "string" ? result : result.message}>
      {text}
    </span>
  );
}

type RateLimitFieldProps = { id: string; label: string; value: number | null; onSave: (n: number | null) => void };

// Save on blur/Enter; empty clears the limit, anything else must be a positive whole number.
function RateLimitField({ id, label, value, onSave }: RateLimitFieldProps) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const [error, setError] = useState("");

  useEffect(() => {
    setText(value === null ? "" : String(value));
    setError("");
  }, [value]);

  const commit = () => {
    const trimmed = text.trim();
    if (trimmed === "") {
      setError("");
      onSave(null);
      return;
    }
    const n = Number(trimmed);
    if (!Number.isInteger(n) || n <= 0) {
      setError("Positive whole number");
      return;
    }
    setError("");
    onSave(n);
  };

  return (
    <div className="flex flex-1 flex-col gap-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        className="h-9 text-sm"
        inputMode="numeric"
        placeholder="no limit"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
        aria-invalid={!!error}
      />
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function ProviderCard({ provider, isFirst, isLast, onMove, onDragStart, onDragOver, onDrop, onPatch, onRemove }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [extraKey, setExtraKey] = useState("");
  const [extraAccount, setExtraAccount] = useState("");
  const [extraError, setExtraError] = useState("");
  const [modelInput, setModelInput] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  // one result per key, same order as key_hints; a string is a call that failed before reaching the provider
  const [testResults, setTestResults] = useState<(TestResult | string)[]>([]);
  const keysSignature = provider.key_hints.join("|");
  useEffect(() => setTestResults([]), [keysSignature]);

  const addExtraKey = async () => {
    const trimmed = extraKey.trim();
    const account = extraAccount.trim();
    if (!trimmed) return;
    if (provider.needs_account_id && !account) {
      setExtraError("Paste the account ID this key belongs to");
      return;
    }
    setExtraError("");
    await onPatch({ add_key: trimmed, add_account_id: account || undefined });
    setExtraKey("");
    setExtraAccount("");
  };

  const addFallbackModel = async () => {
    const trimmed = modelInput.trim();
    if (!trimmed) return;
    await onPatch({ add_model: trimmed });
    setModelInput("");
  };

  const clearKey = async () => {
    setExtraKey("");
    setExtraAccount("");
    setExtraError("");
    await onPatch({ clear_keys: true });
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
    setTestResults([]);
    const results = await Promise.all(provider.key_hints.map((_, i) => llmTest(provider.id, i).catch((e: unknown) => String(e))));
    setTestResults(results);
    setTestBusy(false);
  };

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
          <span className="flex items-center gap-1.5">
            <span className="text-sm font-semibold">{provider.name}</span>
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant="outline" className={provider.trains_on_data ? "text-warning" : "text-success"}>
                    {provider.trains_on_data ? "may train" : "private"}
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>{provider.privacy_note}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </span>
          <span className="text-xs text-muted-foreground">{provider.note}</span>
        </div>

        <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
          <Label htmlFor={`${provider.id}-key`} className="text-xs text-muted-foreground">
            API keys
          </Label>
          {provider.key_guide && <p className="text-xs text-muted-foreground">{provider.key_guide}</p>}
          {provider.key_hints.map((hint, index) => (
            // a saved key looks like a field but is read-only: keys never come back to the webview
            <div key={`${hint}-${index}`} className="flex h-9 items-center gap-2 rounded-md border border-input pr-1 pl-3 font-mono text-sm dark:bg-input/30">
              <span className="w-3 shrink-0 text-xs text-muted-foreground">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate">{hint}</span>
              {testResults[index] !== undefined && <KeyStatus result={testResults[index]} />}
              {provider.needs_account_id && provider.key_accounts[index] && (
                <span className="min-w-0 max-w-[45%] truncate text-xs text-muted-foreground">{provider.key_accounts[index]}</span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${provider.name} key ${index + 1}`}
                title="Remove key"
                onClick={() => void onPatch({ remove_key: index })}
              >
                <X />
              </Button>
            </div>
          ))}
          <div className="flex gap-2">
            <Input
              id={`${provider.id}-key`}
              type="password"
              className="h-9 min-w-0 flex-1 font-mono text-sm"
              placeholder={provider.has_key ? "Add another API key" : "Paste API key"}
              value={extraKey}
              onChange={(e) => setExtraKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void addExtraKey();
              }}
            />
            {provider.needs_account_id && (
              <Input
                id={`${provider.id}-account`}
                className="h-9 min-w-0 flex-1 font-mono text-sm"
                placeholder="Account ID"
                value={extraAccount}
                onChange={(e) => setExtraAccount(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void addExtraKey();
                }}
              />
            )}
            <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" disabled={!extraKey.trim()} onClick={() => void addExtraKey()}>
              Add
            </Button>
          </div>
          {extraError && <p className="text-xs text-destructive">{extraError}</p>}
        </div>

        <div className="flex shrink-0 flex-col gap-1">
          <Label htmlFor={`${provider.id}-model`} className="text-xs text-muted-foreground">
            Coding model
          </Label>
          {/* Test and the chevron sit on the dropdown's line, not centred against the label + dropdown block */}
          <div className="flex items-center gap-3">
            <div className="w-60">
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
            <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" disabled={!provider.has_key || testBusy} onClick={runTest}>
              {testBusy ? "Testing…" : provider.key_count > 1 ? "Test keys" : "Test"}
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
        </div>
      </div>

      {expanded && (
        <div className="flex flex-col gap-4 border-t border-border pt-3.5">
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            <div className="flex flex-col gap-3">
              <span className="text-xs font-semibold text-muted-foreground">Behaviour</span>
              <div className="flex flex-col gap-1">
                <Label className="flex h-9 cursor-pointer items-center gap-2 text-sm">
                  <Switch checked={provider.enabled} onCheckedChange={(checked) => void onPatch({ enabled: checked })} />
                  Enabled
                </Label>
                <p className="pl-10 text-xs text-muted-foreground">Include in the fallback chain</p>
              </div>
              <div className="flex flex-col gap-1">
                <Label className="flex h-9 cursor-pointer items-center gap-2 text-sm">
                  <Switch checked={provider.native_tools} onCheckedChange={(checked) => void onPatch({ native_tools: checked })} />
                  Native tool calls
                </Label>
                <p className="pl-10 text-xs text-muted-foreground">Off = Nexus uses a text format for this model</p>
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <span className="text-xs font-semibold text-muted-foreground">Models &amp; limits</span>
              <div className="flex flex-col gap-1">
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
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-muted-foreground">
                  If the coding model is rate-limited, Nexus tries it on your other keys, then these free models on this provider, then the next provider.
                </span>
                <ul className="flex flex-col gap-1">
                  {provider.free_models.map((model) => (
                    <li key={model} className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-xs">{model}</span>
                      {provider.fallback_models.includes(model) ? (
                        <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => void onPatch({ remove_model: model })}>
                          Remove
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">{model === provider.model ? "selected" : "free"}</span>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="flex gap-2">
                  <Input
                    id={`${provider.id}-fallback-model`}
                    className="h-9 font-mono text-sm"
                    placeholder="Add a free model id"
                    value={modelInput}
                    onChange={(e) => setModelInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void addFallbackModel();
                    }}
                  />
                  <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => void addFallbackModel()}>
                    Add
                  </Button>
                </div>
              </div>
              <div className="flex gap-2">
                <RateLimitField
                  id={`${provider.id}-rpm`}
                  label="Requests / min"
                  value={provider.rpm}
                  onSave={(n) => void onPatch({ rpm: n })}
                />
                <RateLimitField id={`${provider.id}-daily`} label="/ day" value={provider.daily} onSave={(n) => void onPatch({ daily: n })} />
                <RateLimitField
                  id={`${provider.id}-monthly`}
                  label="/ month"
                  value={provider.monthly}
                  onSave={(n) => void onPatch({ monthly: n })}
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            {provider.has_key && (
              <Button type="button" variant="outline" size="sm" className="h-9" onClick={clearKey}>
                {provider.key_count > 1 ? "Clear keys" : "Clear key"}
              </Button>
            )}
            {provider.id.startsWith("custom-") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 text-destructive hover:text-destructive"
                onClick={() => setConfirmRemove(true)}
              >
                Remove
              </Button>
            )}
          </div>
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
