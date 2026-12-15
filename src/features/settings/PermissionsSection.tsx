import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { permsGet, permsSet, verifyGet, verifySet } from "@/lib/tauri";

const RULES: { tool: string; rule: string; className: string }[] = [
  { tool: "read_file, list_dir, search", rule: "Allow (inside the project)", className: "text-success" },
  { tool: "edit_file, write_file", rule: "Ask", className: "text-warning" },
  { tool: "run_command", rule: "Ask, unless the exact command is in the allowlist below", className: "text-warning" },
  { tool: "anything outside the project", rule: "Deny", className: "text-destructive" },
  { tool: ".env files", rule: "Never read into a prompt", className: "text-destructive" },
  { tool: "Context folders", rule: "Read-only", className: "text-muted-foreground" },
];

export function PermissionsSection() {
  const [allowlist, setAllowlist] = useState<string[]>([]);
  const [newCommand, setNewCommand] = useState("");
  const [error, setError] = useState("");
  const [verifyCommand, setVerifyCommand] = useState<string | null>(null);
  const [verifyAvailable, setVerifyAvailable] = useState(true);

  useEffect(() => {
    permsGet()
      .then((p) => setAllowlist(p.command_allowlist))
      .catch((e) => setError(String(e)));
    verifyGet()
      .then(setVerifyCommand)
      .catch(() => setVerifyAvailable(false));
  }, []);

  const save = async (next: string[]) => {
    try {
      setAllowlist((await permsSet(next)).command_allowlist);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  };

  const add = async () => {
    const command = newCommand.trim();
    if (!command || allowlist.includes(command)) return;
    setNewCommand("");
    await save([...allowlist, command]);
  };

  const remove = async (command: string) => {
    await save(allowlist.filter((c) => c !== command));
  };

  const saveVerify = async (next: string) => {
    try {
      setVerifyCommand(await verifySet(next.trim() || null));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <h1 className="font-display text-2xl font-semibold">Permissions</h1>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5">
        <h2 className="text-sm font-semibold">How approvals work</h2>
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th className="border-b border-border py-1.5 pr-4 font-semibold">Tool</th>
              <th className="border-b border-border py-1.5 font-semibold">Rule</th>
            </tr>
          </thead>
          <tbody>
            {RULES.map((r) => (
              <tr key={r.tool}>
                <td className="py-1.5 pr-4 font-mono text-xs">{r.tool}</td>
                <td className={`py-1.5 text-xs ${r.className}`}>{r.rule}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5">
        <h2 className="text-sm font-semibold">Always-allowed commands</h2>
        <div className="flex flex-col gap-2">
          {allowlist.length === 0 && <p className="text-sm text-muted-foreground">No commands allowed yet.</p>}
          {allowlist.map((command) => (
            <div key={command} className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
              <code className="truncate font-mono text-xs">{command}</code>
              <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${command}`} onClick={() => remove(command)}>
                <X className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <Input
            className="h-9 flex-1 font-mono text-sm"
            placeholder="exact command, e.g. npm run lint"
            value={newCommand}
            onChange={(e) => setNewCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
            }}
          />
          <Button type="button" className="h-9" onClick={add}>
            Add
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Exact match only — <code className="font-mono">npm run lint &amp;&amp; rm -rf ~</code> never matches{" "}
          <code className="font-mono">npm run lint</code>.
        </p>
      </div>

      <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-5">
        <h2 className="text-sm font-semibold">Check after editing</h2>
        {verifyAvailable ? (
          <div className="flex flex-col gap-1">
            <Combobox
              aria-label="Check command"
              className="h-9 w-full"
              value={verifyCommand ?? ""}
              onChange={saveVerify}
              allowCustom
              options={allowlist.map((c) => ({ value: c, label: c }))}
              placeholder="No check command set"
              emptyText="Type an exact command, or pick from the allowlist."
            />
            <p className="text-xs text-muted-foreground">
              After the agent edits files, Nexus runs this and sends failures back so it can fix them (up to 2 rounds).
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Open a project in the workspace to set its check command.</p>
        )}
      </div>
    </div>
  );
}
