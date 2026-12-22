import { describe, expect, it } from "vitest";
import { commandOutcome, editStats, summarizeSteps } from "@/features/agent/toolSummary";
import type { ToolCard } from "@/lib/tauri";

function tool(name: string): ToolCard {
  return { name, args: "{}", permission: "read", status: "auto", summary: "" };
}

describe("summarizeSteps", () => {
  it("groups by action, capitalizes only the first segment, in a fixed order", () => {
    const tools = [...Array(5).fill(tool("read_file")), ...Array(4).fill(tool("edit_file")), tool("run_command")];
    expect(summarizeSteps(tools)).toBe("Read 5 files · edited 4 files · ran 1 command");
  });

  it("combines edit_file and write_file into one 'edited' count", () => {
    expect(summarizeSteps([tool("edit_file"), tool("write_file")])).toBe("Edited 2 files");
  });

  it("uses singular wording for a count of one", () => {
    expect(summarizeSteps([tool("read_file")])).toBe("Read 1 file");
  });

  it("returns a fallback when there are no recognized tools", () => {
    expect(summarizeSteps([])).toBe("No steps");
  });

  it("keeps a failed command visible in the collapsed summary", () => {
    const failed = { ...tool("run_command"), status: "ran" as const, summary: "npm run build — exit 127" };
    expect(summarizeSteps([tool("read_file"), failed])).toBe("Read 1 file · ran 1 command · 1 failed");
  });

  it("does not count a server left running in the background as failed", () => {
    const server = { ...tool("run_command"), status: "ran" as const, summary: "npm run dev — running" };
    expect(summarizeSteps([server])).toBe("Ran 1 command");
  });
});

describe("editStats", () => {
  it("pulls the trailing +added −removed off a summary", () => {
    expect(editStats("src/App.tsx +3 −1")).toBe("+3 −1");
  });

  it("returns null when there is no stats suffix", () => {
    expect(editStats("User denied this edit.")).toBeNull();
  });
});

describe("commandOutcome", () => {
  it("reads the trailing exit code", () => {
    expect(commandOutcome("npm test --silent — exit 127")).toBe("exit 127");
  });

  it("reads 'timed out' and 'cancelled'", () => {
    expect(commandOutcome("sleep 999 — timed out")).toBe("timed out");
    expect(commandOutcome("sleep 999 — cancelled")).toBe("cancelled");
    expect(commandOutcome("npm run dev — running")).toBe("running");
  });

  it("returns null when the summary has no outcome", () => {
    expect(commandOutcome("waiting for you")).toBeNull();
  });
});
