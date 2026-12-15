import { privacyChoiceOptions } from "@/features/settings/privacyOptions";
import type { PrivacySettings } from "@/lib/tauri";

type Props = {
  privacy: Pick<PrivacySettings, "guard" | "project">;
  onSelect: (guard: boolean | null) => void;
};

// The three per-project privacy choices, as plain buttons (no native radios) so aria-pressed carries the state.
export function PrivacyChoices({ privacy, onSelect }: Props) {
  return (
    <div className="flex flex-col gap-1">
      {privacyChoiceOptions(privacy).map((choice) => (
        <button
          key={choice.label}
          type="button"
          aria-pressed={choice.active}
          onClick={() => onSelect(choice.value)}
          className={`flex h-auto items-center rounded-md px-2 py-2 text-left text-sm ${
            choice.active ? "bg-accent font-semibold text-accent-foreground" : "text-foreground hover:bg-accent/50"
          }`}
        >
          {choice.label}
        </button>
      ))}
      <p className="px-2 pt-1 text-xs text-muted-foreground">Use Private for company code.</p>
    </div>
  );
}
