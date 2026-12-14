import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { permsGet, permsSet } from "@/lib/tauri";

const RULES: { tool: string; rule: string }[] = [
  { tool: "read_file, list_dir, search", rule: "Allow inside the project" },
  { tool: "edit_file, write_file", rule: "Ask" },
  { tool: "run_command", rule: "Ask, unless the exact command is in the allowlist below" },
  { tool: "anything outside the project", rule: "Deny" },
];

export function PermissionsPage() {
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
    <section className="flex flex-col gap-4 p-6">
      <header className="flex flex-col gap-1">
        <h2 className="font-display text-xl font-semibold">Permissions</h2>
        <p className="text-sm text-muted-foreground">What the agent may do without asking.</p>
      </header>

      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border text-muted-foreground">
            <th className="py-2 pr-4 font-medium">Tool</th>
            <th className="py-2 font-medium">Rule</th>
          </tr>
        </thead>
        <tbody>
          {RULES.map((r) => (
            <tr key={r.tool} className="border-b border-border">
              <td className="py-2 pr-4 font-mono text-xs">{r.tool}</td>
              <td className="py-2">{r.rule}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="flex flex-col gap-2">
        <h3 className="font-display text-base font-semibold">Command allowlist</h3>
        <div className="flex gap-2">
          <Input
            className="h-10 flex-1 font-mono"
            placeholder="exact command, e.g. npm run lint"
            value={newCommand}
            onChange={(e) => setNewCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
            }}
          />
          <Button type="button" className="h-10" onClick={add}>
            Add
          </Button>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <ul className="flex flex-col gap-1">
          {allowlist.map((command) => (
            <li key={command} className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
              <span className="font-mono text-sm">{command}</span>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${command}`} onClick={() => remove(command)}>
                <Trash2 />
              </Button>
            </li>
          ))}
          {allowlist.length === 0 && <li className="text-sm text-muted-foreground">No commands allowlisted yet.</li>}
        </ul>
      </div>
    </section>
  );
}
