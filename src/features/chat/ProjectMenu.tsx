import { FolderOpen, Lock, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ContextFolders } from "@/features/chat/ContextFolders";
import { PrivacyChoices } from "@/features/settings/PrivacyChoices";
import type { ContextFolder, PrivacySettings, ProjectInfo } from "@/lib/tauri";
import { privacyProjectSet } from "@/lib/tauri";

type Props = {
  project: ProjectInfo;
  privacy: PrivacySettings;
  onPrivacyChange: (next: PrivacySettings) => void;
  onChangeFolder: () => void;
  onContextChange: (context: ContextFolder[]) => void;
};

// The session's project in the header: folder, privacy and context folders in one place.
export function ProjectMenu({ project, privacy, onPrivacyChange, onChangeFolder, onContextChange }: Props) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={`max-w-56 ${privacy.effective ? "" : "border-warning/40 text-warning"}`}
          aria-label={`Project ${project.name} — ${privacy.effective ? "Private" : "Open: data may be used for training"}`}
          title={privacy.effective ? undefined : "Open project — data may be used for training"}
        >
          <FolderOpen />
          <span className="truncate">{project.name}</span>
          {privacy.effective ? <Lock className="text-success" /> : <TriangleAlert />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-80 flex-col gap-3 p-3">
        <div className="flex flex-col gap-0.5">
          <span className="truncate text-sm font-semibold">{project.name}</span>
          <span className="font-mono text-xs break-all text-muted-foreground">{project.root}</span>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onChangeFolder}>
          Change folder…
        </Button>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Privacy</span>
          <PrivacyChoices privacy={privacy} onSelect={async (guard) => onPrivacyChange(await privacyProjectSet(guard))} />
        </div>
        <ContextFolders folders={project.context} onChange={onContextChange} />
      </PopoverContent>
    </Popover>
  );
}
