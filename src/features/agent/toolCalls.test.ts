import { describe, expect, it } from "vitest";
import { accumulate, EMPTY_STATE, finish } from "./toolCalls";

function chunk(toolCalls: unknown) {
  return { choices: [{ delta: { tool_calls: toolCalls } }] };
}

describe("toolCalls accumulator", () => {
  it("merges arguments split across chunks", () => {
    let state = EMPTY_STATE;
    state = accumulate(state, chunk([{ index: 0, id: "call_1", function: { name: "read_file", arguments: "" } }]));
    state = accumulate(state, chunk([{ index: 0, function: { arguments: '{"path":"a.' } }]));
    state = accumulate(state, chunk([{ index: 0, function: { arguments: 'ts"}' } }]));
    expect(finish(state)).toEqual([{ id: "call_1", name: "read_file", args: '{"path":"a.ts"}' }]);
  });

  it("tracks two parallel calls by index", () => {
    let state = EMPTY_STATE;
    state = accumulate(state, chunk([{ index: 0, id: "call_1", function: { name: "read_file", arguments: "{}" } }]));
    state = accumulate(state, chunk([{ index: 1, id: "call_2", function: { name: "search", arguments: "{}" } }]));
    expect(finish(state)).toEqual([
      { id: "call_1", name: "read_file", args: "{}" },
      { id: "call_2", name: "search", args: "{}" },
    ]);
  });

  it("returns no calls when the chunk has none", () => {
    let state = EMPTY_STATE;
    state = accumulate(state, { choices: [{ delta: { content: "hi" } }] });
    expect(finish(state)).toEqual([]);
  });
});

describe("missing ids", () => {
  it("gives a tool call without an id a non-empty one", () => {
    const s = accumulate(EMPTY_STATE, { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "read_file", arguments: "{}" } }] } }] });
    expect(finish(s)[0].id).not.toBe("");
  });
});

describe("gemini thought signature", () => {
  it("keeps the signature Gemini streams with a tool call", () => {
    const s = accumulate(EMPTY_STATE, { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "read_file", arguments: "{}" }, extra_content: { google: { thought_signature: "SIG" } } }] } }] });
    expect(finish(s)[0].signature).toBe("SIG");
  });
});
