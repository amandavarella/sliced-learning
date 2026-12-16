import { useCallback, useEffect, useRef, useState } from "react";

// Keeps an open training in step with its original page, for sources that
// offer `liveUpdates` (the extension). The source does the looking; this
// hook decides when to look and what to do with a change:
//
// - when the training opens, and each time the reader comes back to the tab
//   (the moment after pushing a change elsewhere), a change is taken in at
//   once through `onUpdate`
// - once a minute while the tab stays in view, a change is only announced
//   (`pending`), so the text never moves under the reader's eyes
// - a version with less than half the text (`update.shrunk`) is always
//   announced first, whatever found it
// - `checkNow` and `applyPending` are the reader's own buttons
//
// After a failed look the background ones stay away for a while (longer when
// the site asked for it); the reader's own button always looks.
//
// Nothing runs until the source has access to the page's site; `enable`
// asks for it from a click.

const INTERVAL_MS = 60000;
// Coming back to the tab fires both a focus and a visibility event
const RETURN_GAP_MS = 5000;
const FAILURE_PAUSE_MS = 5 * 60 * 1000;

const initialState = { access: "unknown", phase: "idle", checkedAt: null, error: "", pending: null };

export const useLiveUpdates = ({ source, training, onUpdate }) => {
  const live = source?.liveUpdates || null;
  const key = training?.storageKey || "";
  // A newer toolbar capture is waiting for the reader's choice: that banner
  // comes first
  const blocked = Boolean(training?.pendingCapture);
  const [state, setState] = useState(initialState);

  const trainingRef = useRef(training);
  const onUpdateRef = useRef(onUpdate);
  const busyRef = useRef(false);
  const lastStartRef = useRef(0);
  const accessRef = useRef("unknown");
  const pausedUntilRef = useRef(0);
  useEffect(() => {
    trainingRef.current = training;
    onUpdateRef.current = onUpdate;
  });

  const check = useCallback(
    async (trigger) => {
      const current = trainingRef.current;
      if (!live || !current?.storageKey || current.pendingCapture || accessRef.current !== "granted" || busyRef.current) {
        return;
      }
      if (trigger !== "manual" && Date.now() < pausedUntilRef.current) {
        return;
      }
      busyRef.current = true;
      lastStartRef.current = Date.now();
      const checkedKey = current.storageKey;
      setState((previous) => ({ ...previous, phase: "checking", error: "" }));
      try {
        const result = await live.check(current);
        pausedUntilRef.current = 0;
        if (trainingRef.current?.storageKey !== checkedKey) {
          return;
        }
        const takeNow = result.changed && trigger !== "interval" && !result.update.shrunk;
        if (takeNow) {
          await onUpdateRef.current?.(result.update);
        }
        setState((previous) => ({
          ...previous,
          phase: "idle",
          checkedAt: new Date(),
          pending: result.changed && !takeNow ? result.update : null,
        }));
      } catch (error) {
        pausedUntilRef.current = Date.now() + (error?.retryAfterMs || FAILURE_PAUSE_MS);
        if (trainingRef.current?.storageKey === checkedKey) {
          setState((previous) => ({
            ...previous,
            phase: "failed",
            checkedAt: new Date(),
            error: error?.message || "Could not check the page",
          }));
        }
      } finally {
        busyRef.current = false;
      }
    },
    [live],
  );

  // Access for this training's site, then the first look
  useEffect(() => {
    accessRef.current = "unknown";
    pausedUntilRef.current = 0;
    setState(initialState);
    if (!live || !key) {
      return undefined;
    }
    let cancelled = false;
    live.access(trainingRef.current).then(
      (access) => {
        if (cancelled) {
          return;
        }
        accessRef.current = access;
        setState((previous) => ({ ...previous, access }));
        if (access === "granted" && live.background(trainingRef.current)) {
          check("open");
        }
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [live, key, check]);

  // Looking again: on the way back to the tab, and once a minute in view
  const background = Boolean(live && key && !blocked && state.access === "granted" && live.background(training));
  useEffect(() => {
    if (!background) {
      return undefined;
    }
    const onReturn = () => {
      if (document.visibilityState === "visible" && Date.now() - lastStartRef.current > RETURN_GAP_MS) {
        check("return");
      }
    };
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        check("interval");
      }
    }, INTERVAL_MS);
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [background, check]);

  const enable = useCallback(async () => {
    if (!live) {
      return;
    }
    let granted = false;
    try {
      granted = await live.requestAccess(trainingRef.current);
    } catch (error) {
      console.debug("Site access request failed", error?.message || error);
    }
    if (granted) {
      accessRef.current = "granted";
      setState((previous) => ({ ...previous, access: "granted" }));
      check("manual");
    }
  }, [live, check]);

  const checkNow = useCallback(() => check("manual"), [check]);

  const applyPending = useCallback(async () => {
    const update = state.pending;
    if (!update) {
      return;
    }
    setState((previous) => ({ ...previous, pending: null }));
    await onUpdateRef.current?.(update);
  }, [state.pending]);

  return {
    available: Boolean(live && key),
    siteName: live && key ? live.siteName(training) : "",
    background: Boolean(live && key && live.background(training)),
    ...state,
    enable,
    checkNow,
    applyPending,
  };
};
