import { useEffect, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { PermissionsSection } from "@/features/settings/PermissionsSection";
import { PrivacySection } from "@/features/settings/PrivacySection";
import { ProvidersSection } from "@/features/providers/ProvidersSection";
import { RouterSection } from "@/features/router/RouterSection";
import { AboutSection } from "@/features/settings/AboutSection";
import { SkillsSection } from "@/features/skills/SkillsSection";

const NAV = [
  { id: "providers", label: "Providers & keys" },
  { id: "router", label: "Router" },
  { id: "permissions", label: "Permissions" },
  { id: "privacy", label: "Privacy" },
  { id: "skills", label: "Skills & commands" },
  { id: "about", label: "About" },
];

type Props = { section?: string; onBack: () => void; project: { name: string; root: string } | null };

export function SettingsPage({ section, onBack, project }: Props) {
  const [active, setActive] = useState(section ?? "providers");

  // a deep link (e.g. the Sidebar's project button) picks the page to open
  useEffect(() => {
    setActive(section ?? "providers");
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
          <button
            key={n.id}
            type="button"
            aria-current={active === n.id ? "page" : undefined}
            onClick={() => setActive(n.id)}
            className={`flex h-10 items-center rounded-md px-3 text-left text-sm ${
              active === n.id ? "bg-accent font-semibold text-accent-foreground" : "text-muted-foreground hover:bg-accent/50"
            }`}
          >
            {n.label}
          </button>
        ))}
      </nav>

      <div className="flex-1 overflow-y-auto">
        <div data-tauri-drag-region className="h-[28px]" />
        <div className="mx-auto flex max-w-[1080px] flex-col px-8 py-7">
          {active === "providers" && <ProvidersSection />}
          {active === "router" && <RouterSection onNavigate={setActive} />}
          {active === "permissions" && <PermissionsSection />}
          {active === "privacy" && <PrivacySection project={project} />}
          {active === "skills" && <SkillsSection />}
          {active === "about" && <AboutSection />}
        </div>
      </div>
    </div>
  );
}
