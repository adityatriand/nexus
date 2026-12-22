import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { SkillList, SkillMeta } from "@/lib/tauri";
import { skillsConfigGet, skillsConfigSet, skillsScan, skillsToggle } from "@/lib/tauri";

const SOURCE_LABEL: Record<SkillMeta["source"], string> = {
  project: "project",
  nexus: "yours",
  import: "imported",
  builtin: "built in",
};

function SkillGroup({ title, items, onToggle }: { title: string; items: SkillMeta[]; onToggle: (item: SkillMeta, enabled: boolean) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">None found.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => (
            <li key={item.id} className="flex items-center gap-3 rounded-md border border-border bg-card px-3 py-2 text-sm">
              <div className={`flex min-w-0 flex-1 flex-col ${item.enabled ? "" : "opacity-50"}`}>
                <span className="font-mono">
                  {`/${item.name}`}
                  {item.argument_hint && <span className="ml-1 text-xs text-muted-foreground">{item.argument_hint}</span>}
                </span>
                <span className="truncate text-xs text-muted-foreground">{item.description}</span>
              </div>
              <Badge variant="outline" className="shrink-0">
                {item.applied ? "always on" : SOURCE_LABEL[item.source]}
              </Badge>
              <Switch
                checked={item.enabled}
                aria-label={`${item.enabled ? "Turn off" : "Turn on"} ${item.name}`}
                onCheckedChange={(checked) => onToggle(item, checked)}
              />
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
      .then((c) => setDirs(c.dirs))
      .catch((e) => setError(String(e)));
    reload();
  }, [reload]);

  const saveDirs = async (next: string[]) => {
    try {
      setDirs((await skillsConfigSet(next)).dirs);
      setError("");
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  const toggle = async (item: SkillMeta, enabled: boolean) => {
    // optimistic, so the switch moves at once; reload brings back the applied text and the real state
    setList((l) => {
      const flip = (items: SkillMeta[]) => items.map((s) => (s.id === item.id ? { ...s, enabled } : s));
      return { ...l, skills: flip(l.skills), commands: flip(l.commands) };
    });
    try {
      await skillsToggle(item.id, enabled);
      setError("");
    } catch (e) {
      setError(String(e));
    }
    await reload();
  };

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
        composer. Every skill and command has its own switch; Nexus's built-in ones are on until you turn them off.{" "}
        <code className="font-mono text-foreground">small-edits</code> and <code className="font-mono text-foreground">short-replies</code> are
        always on in every action; the rest load only when they fit the task or you type them. A file with the same name in{" "}
        <code className="font-mono text-foreground">~/.nexus</code> replaces the built-in one.
      </p>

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

      <SkillGroup title="Commands" items={list.commands} onToggle={toggle} />
      <SkillGroup title="Skills" items={list.skills} onToggle={toggle} />
    </div>
  );
}
