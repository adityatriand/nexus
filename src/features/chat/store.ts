// Sessions + current session messages, useReducer-based (no state library).
import { useCallback, useEffect, useReducer, useRef, type Dispatch } from "react";
import type { ChatMessage, Session, SessionSummary } from "@/lib/tauri";

type State = {
  sessions: SessionSummary[];
  current: Session | null;
};

export type Action =
  | { type: "sessions"; sessions: SessionSummary[] }
  | { type: "open"; session: Session }
  | { type: "close" }
  | { type: "pin"; providerId: string | null }
  | { type: "append"; message: ChatMessage }
  | { type: "patch"; id: string; patch: Partial<ChatMessage> }
  | { type: "appendText"; id: string; delta: string }
  | { type: "appendToolOutput"; id: string; delta: string }
  | { type: "addSwitch"; id: string; sw: { from: string; reason: string; to?: string } }
  | { type: "title"; title: string };

const MAX_TOOL_OUTPUT_CHARS = 12_000;

function capToolOutput(text: string): string {
  return text.length > MAX_TOOL_OUTPUT_CHARS ? `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n… (truncated)` : text;
}

function mapMessage(state: State, id: string, fn: (m: ChatMessage) => ChatMessage): State {
  if (!state.current) return state;
  return { ...state, current: { ...state.current, messages: state.current.messages.map((m) => (m.id === id ? fn(m) : m)) } };
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "sessions":
      return { ...state, sessions: action.sessions };
    case "open":
      return { ...state, current: action.session };
    case "close":
      return { ...state, current: null };
    case "pin":
      return state.current ? { ...state, current: { ...state.current, pinned_provider: action.providerId } } : state;
    case "append":
      return state.current
        ? { ...state, current: { ...state.current, messages: [...state.current.messages, action.message] } }
        : state;
    case "patch":
      return mapMessage(state, action.id, (m) => ({ ...m, ...action.patch }));
    case "appendText":
      return mapMessage(state, action.id, (m) => ({ ...m, content: m.content + action.delta }));
    case "appendToolOutput":
      return mapMessage(state, action.id, (m) =>
        m.tool ? { ...m, tool: { ...m.tool, output: capToolOutput((m.tool.output ?? "") + action.delta) } } : m,
      );
    case "addSwitch":
      // caller drops the partial stream text when the router moves to the next provider
      return mapMessage(state, action.id, (m) => ({ ...m, content: "", switches: [...(m.switches ?? []), action.sw] }));
    case "title":
      return state.current ? { ...state, current: { ...state.current, title: action.title } } : state;
    default:
      return state;
  }
}

export function useChatStore() {
  const [state, dispatch] = useReducer(reducer, { sessions: [], current: null });
  return { state, dispatch };
}

// Streamed tokens and command lines arrive faster than the chat needs to paint. Coalesce them
// to one update per frame, and flush immediately before any other action so order stays intact.
export function useBatchedDispatch(dispatch: Dispatch<Action>): { dispatch: Dispatch<Action>; flush: () => void } {
  const pendingText = useRef(new Map<string, string>());
  const pendingTool = useRef(new Map<string, string>());
  const frame = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    const texts = pendingText.current;
    const tools = pendingTool.current;
    pendingText.current = new Map();
    pendingTool.current = new Map();
    for (const [id, delta] of texts) dispatch({ type: "appendText", id, delta });
    for (const [id, delta] of tools) dispatch({ type: "appendToolOutput", id, delta });
  }, [dispatch]);

  const batched = useCallback<Dispatch<Action>>(
    (action) => {
      if (action.type === "appendText") {
        pendingText.current.set(action.id, (pendingText.current.get(action.id) ?? "") + action.delta);
        if (frame.current === null) frame.current = requestAnimationFrame(flush);
        return;
      }
      if (action.type === "appendToolOutput") {
        pendingTool.current.set(action.id, (pendingTool.current.get(action.id) ?? "") + action.delta);
        if (frame.current === null) frame.current = requestAnimationFrame(flush);
        return;
      }
      flush();
      dispatch(action);
    },
    [dispatch, flush],
  );

  useEffect(() => () => flush(), [flush]);

  return { dispatch: batched, flush };
}
