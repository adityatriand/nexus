import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { SkillList, SkillMeta } from "@/lib/tauri";
import { skillsConfigGet, skillsConfigSet, skillsScan } from "@/lib/tauri";

const SOURCE_LABEL: Record<SkillMeta["source"], string> = { project: "project", nexus: "nexus", claude: "claude" };

function SkillGroup({ title, items }: { title: string; items: SkillMeta[] }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-display text-base font-semibold">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">None found.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm">
              <div className="flex min-w-0 flex-col">
                <span className="font-mono">
                  {`/${item.name}`}
                  {item.argument_hint && <span className="ml-1 text-xs text-muted-foreground">{item.argument_hint}</span>}
                </span>
                <span className="truncate text-xs text-muted-foreground">{item.description}</span>
              </div>
              <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">{SOURCE_LABEL[item.source]}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SkillsPage() {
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

  const toggleIncludeClaude = async () => {
    try {
      const { include_claude } = await skillsConfigSet(!includeClaude);
      setIncludeClaude(include_claude);
      setError("");
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <section className="flex flex-col gap-4 p-6">
      <header className="flex flex-col gap-1">
        <h2 className="font-display text-xl font-semibold">Skills & commands</h2>
        <p className="text-sm text-muted-foreground">
          Loaded from <code className="font-mono">{"<project>/.claude/skills|commands"}</code>,{" "}
          <code className="font-mono">~/.nexus/skills|commands</code> and <code className="font-mono">~/.claude/skills|commands</code>, in that order
          of precedence.
        </p>
      </header>

      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={includeClaude} onChange={toggleIncludeClaude} />
          Include ~/.claude
        </label>
        <Button type="button" variant="outline" className="h-10" onClick={reload}>
          Refresh
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <SkillGroup title="Commands" items={list.commands} />
      <SkillGroup title="Skills" items={list.skills} />
    </section>
  );
}
