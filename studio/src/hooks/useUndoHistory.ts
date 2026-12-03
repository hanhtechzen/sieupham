import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Snapshot-based undo / redo.
 *
 * - `snapshot` is the full editable document state (memoised by the caller) and `key` its
 *   serialised form; every distinct key becomes one history step.
 * - Rapid changes (slider drags, timeline drags, typing) are coalesced: a step is committed
 *   only after `debounceMs` without further change and while `isInteracting()` is false.
 * - `absorb()` marks the next change as system-driven (project load, media metadata) so it
 *   becomes the new baseline instead of an undoable step.
 */
export function useUndoHistory<T>(
  snapshot: T,
  key: string,
  apply: (snap: T) => void,
  opts: { limit?: number; debounceMs?: number; isInteracting?: () => boolean } = {}
) {
  const { limit = 100, debounceMs = 350, isInteracting } = opts;
  const committed = useRef<{ snap: T; key: string } | null>(null);
  const past = useRef<Array<{ snap: T; key: string }>>([]);
  const future = useRef<Array<{ snap: T; key: string }>>([]);
  const absorbRef = useRef(0);
  const latest = useRef({ snapshot, key });
  latest.current = { snapshot, key };
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);

  const commitPending = useCallback(() => {
    const cur = latest.current;
    const base = committed.current;
    if (!base) {
      committed.current = { snap: cur.snapshot, key: cur.key };
      return;
    }
    if (cur.key === base.key) return;
    past.current.push(base);
    if (past.current.length > limit) past.current.shift();
    future.current = [];
    committed.current = { snap: cur.snapshot, key: cur.key };
    bump();
  }, [limit]);

  useEffect(() => {
    if (!committed.current) {
      committed.current = { snap: snapshot, key };
      return;
    }
    if (key === committed.current.key) return;
    if (absorbRef.current > Date.now()) {
      committed.current = { snap: snapshot, key };
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (isInteracting && isInteracting()) {
        timer = setTimeout(tick, debounceMs);
        return;
      }
      commitPending();
    };
    timer = setTimeout(tick, debounceMs);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const undo = useCallback(() => {
    commitPending();
    const prev = past.current.pop();
    if (!prev || !committed.current) return false;
    future.current.push(committed.current);
    committed.current = prev;
    apply(prev.snap);
    bump();
    return true;
  }, [apply, commitPending]);

  const redo = useCallback(() => {
    commitPending();
    const next = future.current.pop();
    if (!next || !committed.current) return false;
    past.current.push(committed.current);
    committed.current = next;
    apply(next.snap);
    bump();
    return true;
  }, [apply, commitPending]);

  /** Treat changes within the next `ms` as the new baseline (not undoable). */
  const absorb = useCallback((ms = 600) => {
    absorbRef.current = Date.now() + ms;
  }, []);

  /** Drop all history and use the current state as the baseline. */
  const reset = useCallback(() => {
    past.current = [];
    future.current = [];
    committed.current = { snap: latest.current.snapshot, key: latest.current.key };
    bump();
  }, []);

  return {
    undo,
    redo,
    absorb,
    reset,
    canUndo: past.current.length > 0 || (committed.current !== null && committed.current.key !== key),
    canRedo: future.current.length > 0,
    undoCount: past.current.length,
    redoCount: future.current.length,
    version,
  };
}
