import { describe, expect, it } from "vitest";
import { shouldSkipEscape } from "@/lib/useShortcuts";

function fakeElement(attrs: Record<string, string>, insideDialog: boolean) {
  return {
    getAttribute: (name: string) => attrs[name] ?? null,
    closest: (selector: string) => (insideDialog && selector === '[role="dialog"]' ? ({} as Element) : null),
  };
}

describe("shouldSkipEscape", () => {
  it("skips when the event was already handled", () => {
    expect(shouldSkipEscape(null, true)).toBe(true);
  });

  it("does not skip with no active element and an unhandled event", () => {
    expect(shouldSkipEscape(null, false)).toBe(false);
  });

  it("skips when focus is inside an open dialog", () => {
    expect(shouldSkipEscape(fakeElement({}, true), false)).toBe(true);
  });

  it("skips when focus is a combobox with an open listbox", () => {
    const combobox = fakeElement({ role: "combobox", "aria-expanded": "true" }, false);
    expect(shouldSkipEscape(combobox, false)).toBe(true);
  });

  it("does not skip a combobox with a closed listbox", () => {
    const combobox = fakeElement({ role: "combobox", "aria-expanded": "false" }, false);
    expect(shouldSkipEscape(combobox, false)).toBe(false);
  });
});
