import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { ProviderPatch, ProviderView, TestResult } from "@/lib/tauri";
import { llmModels, llmTest } from "@/lib/tauri";

type Props = {
  provider: ProviderView;
  isFirst: boolean;
  isLast: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onPatch: (patch: ProviderPatch) => Promise<void>;
  onRemove: () => Promise<void>;
};

function statusColor(result: TestResult) {
  if (result.ok) return "text-success";
  if (result.status >= 400 && result.status < 500) return "text-warning";
  return "text-destructive";
}

export function ProviderCard({ provider, isFirst, isLast, onMoveUp, onMoveDown, onPatch, onRemove }: Props) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [modelInput, setModelInput] = useState(provider.model);
  const [accountInput, setAccountInput] = useState(provider.account_id ?? "");
  const [models, setModels] = useState<string[]>([]);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [modelsError, setModelsError] = useState("");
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

  const saveModel = async () => {
    if (modelInput.trim() && modelInput !== provider.model) await onPatch({ model: modelInput });
  };

  const saveAccountId = async () => {
    if (accountInput !== (provider.account_id ?? "")) await onPatch({ account_id: accountInput });
  };

  const loadModels = async () => {
    setModelsBusy(true);
    setModelsError("");
    try {
      setModels(await llmModels(provider.id));
    } catch (e) {
      setModelsError(String(e));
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

  const modelListId = `${provider.id}-models`;

  return (
    <article className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-semibold">{provider.name}</h3>
          <p className="text-sm text-muted-foreground">{provider.note}</p>
        </div>
        <div className="flex gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            aria-label={`Move ${provider.name} up`}
            disabled={isFirst}
            onClick={onMoveUp}
          >
            <ArrowUp />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            aria-label={`Move ${provider.name} down`}
            disabled={isLast}
            onClick={onMoveDown}
          >
            <ArrowDown />
          </Button>
          {provider.id.startsWith("custom-") && (
            <Button type="button" variant="outline" size="sm" className="h-10" onClick={() => setConfirmRemove(true)}>
              Remove
            </Button>
          )}
        </div>
      </div>

      <label className="flex h-10 w-fit cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={provider.enabled}
          onChange={(e) => void onPatch({ enabled: e.target.checked })}
          className="size-4"
        />
        Enabled
      </label>

      <div className="flex flex-col gap-1">
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={provider.native_tools}
            onChange={(e) => void onPatch({ native_tools: e.target.checked })}
            className="size-4"
          />
          Native tool calls
        </label>
        <p className="text-sm text-muted-foreground">Off = Nexus uses a text format for this model</p>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${provider.id}-key`} className="text-sm text-muted-foreground">
            API key
          </label>
          <Input
            id={`${provider.id}-key`}
            type="password"
            className="h-10 w-64"
            placeholder={provider.key_hint ?? "Paste API key"}
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            onBlur={saveKey}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveKey();
            }}
          />
        </div>
        {provider.has_key && (
          <Button type="button" variant="outline" size="sm" className="h-10" onClick={clearKey}>
            Clear
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${provider.id}-model`} className="text-sm text-muted-foreground">
            Model
          </label>
          <Input
            id={`${provider.id}-model`}
            list={modelListId}
            className="h-10 w-64"
            value={modelInput}
            onChange={(e) => setModelInput(e.target.value)}
            onBlur={saveModel}
          />
          <datalist id={modelListId}>
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        <Button type="button" variant="secondary" className="h-10" disabled={modelsBusy} onClick={loadModels}>
          {modelsBusy ? "Loading…" : "Load models"}
        </Button>
        {modelsError && <span className="text-sm text-destructive">{modelsError}</span>}
      </div>

      {provider.needs_account_id && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${provider.id}-account`} className="text-sm text-muted-foreground">
            Account ID
          </label>
          <Input
            id={`${provider.id}-account`}
            className="h-10 w-64"
            value={accountInput}
            onChange={(e) => setAccountInput(e.target.value)}
            onBlur={saveAccountId}
          />
        </div>
      )}

      <div className="flex items-center gap-3">
        <Button type="button" className="h-10" disabled={!provider.has_key || testBusy} onClick={runTest}>
          {testBusy ? "Testing…" : "Test"}
        </Button>
        {testResult && (
          <span className={statusColor(testResult)}>
            {`HTTP ${testResult.status} · ${testResult.latency_ms}ms${testResult.message ? ` · ${testResult.message}` : ""}`}
          </span>
        )}
        {testError && <span className="text-sm text-destructive">{testError}</span>}
      </div>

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
