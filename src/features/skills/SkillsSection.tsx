import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { SkillList, SkillMeta } from "@/lib/tauri";
import { skillsConfigGet, skillsConfigSet, skillsScan } from "@/lib/tauri";

const SOURCE_LABEL: Record<SkillMeta["source"], string> = {
  project: "project",
  nexus: "yours",
  import: "imported",
  builtin: "built in",
};

function SkillGroup({ title, items }: { title: string; items: SkillMeta[] }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">None found.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm">
              <div className="flex min-w-0 flex-col">
                <span className="font-mono">
                  {`/${item.name}`}
                  {item.argument_hint && <span className="ml-1 text-xs text-muted-foreground">{item.argument_hint}</span>}
                </span>
                <span className="truncate text-xs text-muted-foreground">{item.description}</span>
              </div>
              <Badge variant="outline" className="shrink-0">
                {SOURCE_LABEL[item.source]}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SkillsSection() {
  const [list, setList] = useState<SkillList>({ skills: [], commands: [], applied: "" });
  const [dirs, setDirs] = useState<string[]>([]);
  const [builtin, setBuiltin] = useState(true);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      setList(await skillsScan());
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    skillsConfigGet()
      .then((c) => {
        setDirs(c.dirs);
        setBuiltin(c.builtin);
      })
      .catch((e) => setError(String(e)));
    reload();
  }, [reload]);

  const saveConfig = async (nextDirs: string[], nextBuiltin: boolean) => {
    try {
      const saved = await skillsConfigSet(nextDirs, nextBuiltin);
      setDirs(saved.dirs);
      setBuiltin(saved.builtin);
      setError("");
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  const saveDirs = (next: string[]) => saveConfig(next, builtin);

  const addFolder = async () => {
    const picked = await openDialog({ directory: true, multiple: false });
    if (!picked || typeof picked !== "string") return;
    if (dirs.includes(picked)) return;
    await saveDirs([...dirs, picked]);
  };

  const ownCount = list.skills.filter((s) => s.source === "nexus").length + list.commands.filter((c) => c.source === "nexus").length;
  const importCount = list.skills.filter((s) => s.source === "import").length + list.commands.filter((c) => c.source === "import").length;

  return (
    <div className="flex flex-col gap-3">
      <h2 className="font-display text-lg font-semibold">Skills &amp; commands</h2>
      <p className="text-sm text-muted-foreground">
        Folders of <code className="font-mono text-foreground">SKILL.md</code> skills and command{" "}
        <code className="font-mono text-foreground">.md</code> files. Type <code className="font-mono text-primary">/name</code> in the
        composer. Built-in skills <code className="font-mono text-foreground">small-edits</code> and{" "}
        <code className="font-mono text-foreground">short-replies</code> apply on every action until you turn them off.{" "}
        <code className="font-mono text-foreground">/brief</code>, <code className="font-mono text-foreground">/ask</code>,{" "}
        <code className="font-mono text-foreground">/fix</code>, <code className="font-mono text-foreground">/review</code>, and{" "}
        <code className="font-mono text-foreground">/locate</code> stay available while built-in skills are on. A file with the same name in{" "}
        <code className="font-mono text-foreground">~/.nexus</code> replaces the built-in one.
      </p>

      <Label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-muted-foreground">
        <Switch checked={builtin} onCheckedChange={(checked) => void saveConfig(dirs, checked)} />
        {builtin ? "Built-in skills · on" : "Built-in skills · off, only your own skills"}
      </Label>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3.5">
          <span className="font-mono text-sm">~/.nexus/skills, ~/.nexus/commands</span>
          <span className="text-sm text-muted-foreground">{`Your skills · ${ownCount} found`}</span>
        </div>
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3.5">
          <span className="text-sm font-medium">Imported folders</span>
          <span className="text-sm text-muted-foreground">
            {`Any folder · ${importCount} found. A folder with skills/ and commands/ works, and so does a folder of SKILL.md packages. ~/.claude is included until you remove it.`}
          </span>
          {dirs.length === 0 && <p className="text-sm text-muted-foreground">No imported folders.</p>}
          <ul className="flex flex-col gap-1">
            {dirs.map((dir) => (
              <li key={dir} className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{dir}</span>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${dir}`} onClick={() => void saveDirs(dirs.filter((d) => d !== dir))}>
                  <X />
                </Button>
              </li>
            ))}
          </ul>
          <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => void addFolder()}>
            Add folder
          </Button>
        </div>
        <div className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3.5">
          <span className="font-mono text-sm">&lt;project&gt;/.nexus, &lt;project&gt;/.claude</span>
          <span className="text-sm text-muted-foreground">This project, when one is open. AGENTS.md is added to the prompt.</span>
        </div>
      </div>

      <div>
        <Button type="button" variant="outline" className="h-10" onClick={reload}>
          Refresh
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <SkillGroup title="Commands" items={list.commands} />
      <SkillGroup title="Skills" items={list.skills} />
    </div>
  );
}
