import { describe, expect, it } from "vitest";
import { privacyChoiceOptions } from "@/features/settings/privacyOptions";

describe("privacyChoiceOptions", () => {
  it("marks 'follow default' active when the project has no override", () => {
    const options = privacyChoiceOptions({ guard: true, project: null });
    expect(options.find((o) => o.value === null)?.active).toBe(true);
    expect(options.find((o) => o.value === true)?.active).toBe(false);
    expect(options.find((o) => o.value === false)?.active).toBe(false);
  });

  it("marks 'always private' active when the project overrides to true", () => {
    const options = privacyChoiceOptions({ guard: false, project: true });
    expect(options.find((o) => o.value === true)?.active).toBe(true);
    expect(options.find((o) => o.value === null)?.active).toBe(false);
  });

  it("marks 'open' active when the project overrides to false", () => {
    const options = privacyChoiceOptions({ guard: true, project: false });
    expect(options.find((o) => o.value === false)?.active).toBe(true);
  });

  it("names the global default in the 'follow default' label", () => {
    expect(privacyChoiceOptions({ guard: true, project: null })[0].label).toContain("Private");
    expect(privacyChoiceOptions({ guard: false, project: null })[0].label).toContain("Open");
  });
});
