import { useEffect, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { PermissionsSection } from "@/features/settings/PermissionsSection";
import { ProvidersSection } from "@/features/providers/ProvidersSection";
import { RouterSection } from "@/features/router/RouterSection";
import { SkillsSection } from "@/features/skills/SkillsSection";

const NAV = [
  { id: "providers", label: "Providers & keys" },
  { id: "router", label: "Router" },
  { id: "permissions", label: "Permissions" },
  { id: "skills", label: "Skills & commands" },
];

type Props = { section?: string; onBack: () => void };

export function SettingsPage({ section, onBack }: Props) {
  const [active, setActive] = useState(section ?? "providers");
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    const id = section ?? "providers";
    setActive(id);
    sectionRefs.current[id]?.scrollIntoView({ block: "start" });
  }, [section]);

  return (
    <div className="flex h-full w-full">
      <nav aria-label="Settings sections" className="flex w-full shrink-0 flex-col gap-1 border-r border-border bg-card p-3 lg:w-56">
        <div data-tauri-drag-region className="h-[28px] shrink-0" />
        <button
          type="button"
          onClick={onBack}
          className="mb-3 flex h-10 items-center gap-2 px-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ChevronLeft className="size-4" /> Back to workspace
        </button>
        {NAV.map((n) => (
          <a
            key={n.id}
            href={`#${n.id}`}
            aria-current={active === n.id ? "page" : undefined}
            onClick={() => setActive(n.id)}
            className={`flex h-10 items-center rounded-md px-3 text-sm ${
              active === n.id ? "bg-accent font-semibold text-accent-foreground" : "text-muted-foreground hover:bg-accent/50"
            }`}
          >
            {n.label}
          </a>
        ))}
      </nav>

      <div className="flex-1 overflow-y-auto">
        <div data-tauri-drag-region className="h-[28px]" />
        <div className="mx-auto flex max-w-[1080px] flex-col gap-10 px-8 py-7">
          <section
            className="scroll-mt-6"
            ref={(el) => {
              sectionRefs.current.providers = el;
            }}
            id="providers"
          >
            <ProvidersSection />
          </section>
          <section
            className="scroll-mt-6"
            ref={(el) => {
              sectionRefs.current.router = el;
            }}
            id="router"
          >
            <RouterSection />
          </section>
          <section
            className="scroll-mt-6"
            ref={(el) => {
              sectionRefs.current.permissions = el;
            }}
            id="permissions"
          >
            <PermissionsSection />
          </section>
          <section
            className="scroll-mt-6"
            ref={(el) => {
              sectionRefs.current.skills = el;
            }}
            id="skills"
          >
            <SkillsSection />
          </section>
        </div>
      </div>
    </div>
  );
}
