import { useCallback, useEffect, useRef, useState } from "react";

const BOTTOM_THRESHOLD_PX = 80;

// Sticks a scroll container to the bottom while new content streams in (dep changes); once the user
// scrolls away from the bottom it keeps their position until they scroll back or call scrollToBottom.
export function useStickyScroll<T extends HTMLElement>(dep: unknown) {
  const ref = useRef<T>(null);
  const stuckRef = useRef(true);
  const [stuck, setStuck] = useState(true);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    stuckRef.current = true;
    setStuck(true);
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior });
  }, []);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD_PX;
    if (stuckRef.current === atBottom) return;
    stuckRef.current = atBottom;
    setStuck(atBottom);
  }, []);

  useEffect(() => {
    if (stuckRef.current) ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [dep]);

  return { ref, stuck, onScroll, scrollToBottom };
}
