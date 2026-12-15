// Pure: the three project-privacy choices (follow default / always private / open), with which one is
// currently active. No React/Tauri.
import type { PrivacySettings } from "@/lib/tauri";

export type PrivacyChoice = { label: string; value: boolean | null; active: boolean };

export function privacyChoiceOptions(privacy: Pick<PrivacySettings, "guard" | "project">): PrivacyChoice[] {
  return [
    { label: `Follow default (${privacy.guard ? "Private" : "Open"})`, value: null, active: privacy.project === null },
    { label: "Always private — only providers that don't train", value: true, active: privacy.project === true },
    { label: "Open — all providers, incl. Gemini free and Cohere trial", value: false, active: privacy.project === false },
  ];
}
