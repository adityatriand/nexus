import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { ConfigView } from "@/lib/tauri";
import { configAddProvider } from "@/lib/tauri";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: (config: ConfigView) => void;
};

const defaultContextTokens = 32000;

export function AddProviderDialog({ open, onOpenChange, onAdded }: Props) {
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [contextTokens, setContextTokens] = useState(defaultContextTokens);
  const [nativeTools, setNativeTools] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName("");
    setBaseUrl("");
    setModel("");
    setContextTokens(defaultContextTokens);
    setNativeTools(true);
    setError("");
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const config = await configAddProvider({
        name,
        base_url: baseUrl,
        model,
        native_tools: nativeTools,
        context_tokens: contextTokens,
      });
      onAdded(config);
      onOpenChange(false);
      reset();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) reset();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add custom provider</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="custom-name" className="text-sm text-muted-foreground">
              Name
            </label>
            <Input id="custom-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="custom-base-url" className="text-sm text-muted-foreground">
              Base URL
            </label>
            <Input
              id="custom-base-url"
              placeholder="https://api.example.com/v1"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="custom-model" className="text-sm text-muted-foreground">
              Model
            </label>
            <Input id="custom-model" value={model} onChange={(e) => setModel(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="custom-context" className="text-sm text-muted-foreground">
              Context size
            </label>
            <Input
              id="custom-context"
              type="number"
              value={contextTokens}
              onChange={(e) => setContextTokens(Number(e.target.value))}
            />
          </div>
          <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={nativeTools}
              onChange={(e) => setNativeTools(e.target.checked)}
              className="size-4"
            />
            Native tool calls
          </label>
          <p className="text-sm text-muted-foreground">
            Any OpenAI-compatible /chat/completions endpoint. Local servers (Ollama, LM Studio) can use
            http://localhost — they usually accept any API key.
          </p>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={busy} onClick={submit}>
            {busy ? "Adding…" : "Add provider"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
