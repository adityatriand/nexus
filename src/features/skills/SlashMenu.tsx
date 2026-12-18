import type { SkillMeta } from "@/lib/tauri";

const SOURCE_LABEL: Record<SkillMeta["source"], string> = {
  project: "project",
  nexus: "yours",
  import: "imported",
  builtin: "built in",
};

type Props = {
  id: string;
  items: SkillMeta[];
  activeIndex: number;
  onPick: (item: SkillMeta) => void;
};

export function SlashMenu({ id, items, activeIndex, onPick }: Props) {
  if (items.length === 0) return null;

  return (
    <ul id={id} role="listbox" aria-label="Slash commands" className="max-h-64 overflow-auto rounded-md border border-border bg-popover p-1 text-sm shadow-md">
      {items.map((item, i) => (
        <li
          key={item.id}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === activeIndex}
          className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 ${i === activeIndex ? "bg-accent text-accent-foreground" : ""}`}
          // mousedown (not click) fires before the textarea's blur, so focus never leaves it
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(item);
          }}
        >
          <span className="font-mono">{`/${item.name}`}</span>
          {item.argument_hint && <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.argument_hint}</span>}
          <span className="flex-1 truncate text-xs text-muted-foreground">{item.description}</span>
          <span className="shrink-0 rounded-full border border-border px-1.5 text-[10px] text-muted-foreground">{SOURCE_LABEL[item.source]}</span>
        </li>
      ))}
    </ul>
  );
}
