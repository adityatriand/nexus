import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { SkillList, SkillMeta } from "@/lib/tauri";
import { skillsConfigGet, skillsConfigSet, skillsScan } from "@/lib/tauri";

const SOURCE_LABEL: Record<SkillMeta["source"], string> = { project: "project", nexus: "nexus", claude: "claude" };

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
  const [list, setList] = useState<SkillList>({ skills: [], commands: [] });
  const [includeClaude, setIncludeClaude] = useState(false);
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
      .then((c) => setIncludeClaude(c.include_claude))
      .catch((e) => setError(String(e)));
    reload();
  }, [reload]);

  const toggleIncludeClaude = async (checked: boolean) => {
    try {
      const { include_claude } = await skillsConfigSet(checked);
      setIncludeClaude(include_claude);
      setError("");
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  const ownCount = list.skills.filter((s) => s.source === "nexus").length + list.commands.filter((c) => c.source === "nexus").length;

  return (
    <div className="flex flex-col gap-3">
      <h2 className="font-display text-lg font-semibold">Skills &amp; commands</h2>
      <p className="text-sm text-muted-foreground">
        Same files as Claude Code: <code className="font-mono text-foreground">SKILL.md</code> folders and command{" "}
        <code className="font-mono text-foreground">.md</code> files. Type <code className="font-mono text-primary">/name</code> in the
        composer to run one.
      </p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3.5">
          <span className="font-mono text-sm">~/.nexus/skills</span>
          <span className="text-sm text-muted-foreground">{`Your own skills · ${ownCount} found`}</span>
        </div>
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3.5">
          <span className="font-mono text-sm">~/.claude/skills, ~/.claude/commands</span>
          <Label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-muted-foreground">
            <Switch checked={includeClaude} onCheckedChange={toggleIncludeClaude} />
            {includeClaude ? "Read-only import · on" : "Read-only import · off"}
          </Label>
        </div>
        <div className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3.5">
          <span className="font-mono text-sm">&lt;project&gt;/.claude, AGENTS.md</span>
          <span className="text-sm text-muted-foreground">Project rules and skills · on</span>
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
