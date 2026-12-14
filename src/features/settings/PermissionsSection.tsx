import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { permsGet, permsSet } from "@/lib/tauri";

const RULES: { tool: string; rule: string; color: string }[] = [
  { tool: "read_file, list_dir, search", rule: "Allow (inside the project)", color: "text-success" },
  { tool: "edit_file, write_file", rule: "Ask", color: "text-warning" },
  { tool: "run_command", rule: "Ask, unless the exact command is in the allowlist below", color: "text-warning" },
  { tool: "anything outside the project", rule: "Deny", color: "text-destructive" },
];

export function PermissionsSection() {
  const [allowlist, setAllowlist] = useState<string[]>([]);
  const [newCommand, setNewCommand] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    permsGet()
      .then((p) => setAllowlist(p.command_allowlist))
      .catch((e) => setError(String(e)));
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

  return (
    <div className="flex flex-col gap-3">
      <h2 className="font-display text-lg font-semibold">Permissions</h2>
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full min-w-[520px] border-collapse text-left text-sm">
          <thead>
            <tr className="text-muted-foreground">
              <th className="border-b border-border px-4 py-2.5 font-semibold">Tool</th>
              <th className="border-b border-border px-4 py-2.5 font-semibold">Default</th>
              <th className="border-b border-border px-4 py-2.5 font-semibold">Always allowed</th>
            </tr>
          </thead>
          <tbody>
            {RULES.map((r) => (
              <tr key={r.tool}>
                <td className="px-4 py-2.5 font-mono text-xs">{r.tool}</td>
                <td className={`px-4 py-2.5 ${r.color}`}>{r.rule}</td>
                <td className="px-4 py-2.5">
                  {r.tool === "run_command" ? (
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap gap-1.5">
                        {allowlist.map((command) => (
                          <Badge key={command} variant="outline" className="gap-1 font-mono">
                            {command}
                            <button type="button" aria-label={`Remove ${command}`} onClick={() => remove(command)}>
                              <X className="size-3" />
                            </button>
                          </Badge>
                        ))}
                        {allowlist.length === 0 && <span className="text-xs text-muted-foreground">—</span>}
                      </div>
                      <div className="flex gap-2">
                        <Input
                          className="h-8 flex-1 font-mono text-xs"
                          placeholder="exact command, e.g. npm run lint"
                          value={newCommand}
                          onChange={(e) => setNewCommand(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") add();
                          }}
                        />
                        <Button type="button" size="sm" className="h-8" onClick={add}>
                          Add
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
