import { useCallback, useEffect, useRef, useState } from "react";

// Keeps an open training in step with its original page, for sources that
// offer `liveUpdates` (the extension). The source does the looking; this
// hook decides when to look and what to do with a change:
//
// - when the training opens, and each time the reader comes back to the tab
//   (the moment after pushing a change elsewhere), a change is taken in at
//   once through `onUpdate`. A site can take a while to serve what was just
//   pushed (GitHub kept the old page for over ten seconds in a real run), so
//   a look on the way back that finds nothing is repeated a few times over
//   the next minute, and those still count as coming back.
// - once a minute while the tab stays in view, a change is only announced
//   (`pending`), so the text never moves under the reader's eyes
// - a version with less than half the text (`update.shrunk`) is always
//   announced first, whatever found it
// - `checkNow` and `applyPending` are the reader's own buttons
//
// After a failed look the once-a-minute ones stay away for a while (longer
// when the site asked for it). Coming back to the tab only waits a minute,
// since it happens when the reader expects a change, and the reader's own
// button always looks.
//
// Nothing runs until the source has access to the page's site; `enable`
// asks for it from a click.

const INTERVAL_MS = 60000;
// Coming back to the tab fires both a focus and a visibility event
const RETURN_GAP_MS = 5000;
const FAILURE_PAUSE_MS = 5 * 60 * 1000;
const RETURN_PAUSE_MS = 60 * 1000;
// The further looks after coming back to the tab, each counted from the one
// before: about 8, 23 and 53 seconds after the return
const FOLLOW_UPS_MS = [8000, 15000, 30000];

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
  // { at, ms }: when the last look failed and how long to stay away
  const failureRef = useRef(null);
  const followUpRef = useRef(null);
  const followUpStepRef = useRef(0);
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
      const failure = failureRef.current;
      if (failure && trigger !== "manual") {
        const pause = trigger === "interval" ? failure.ms : Math.min(failure.ms, RETURN_PAUSE_MS);
        if (Date.now() < failure.at + pause) {
          return;
        }
      }
      clearTimeout(followUpRef.current);
      busyRef.current = true;
      lastStartRef.current = Date.now();
      const checkedKey = current.storageKey;
      setState((previous) => ({ ...previous, phase: "checking", error: "" }));
      try {
        const result = await live.check(current);
        failureRef.current = null;
        if (trainingRef.current?.storageKey !== checkedKey) {
          return;
        }
        const takeNow = result.changed && trigger !== "interval" && !result.update.shrunk;
        if (trigger === "return") {
          followUpStepRef.current = 0;
        }
        const followsReturn = trigger === "return" || trigger === "follow-up";
        if (!result.changed && followsReturn && followUpStepRef.current < FOLLOW_UPS_MS.length) {
          const delay = FOLLOW_UPS_MS[followUpStepRef.current];
          followUpStepRef.current += 1;
          followUpRef.current = setTimeout(() => {
            if (document.visibilityState === "visible") {
              check("follow-up");
            }
          }, delay);
        }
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
        failureRef.current = { at: Date.now(), ms: error?.retryAfterMs || FAILURE_PAUSE_MS };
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
    failureRef.current = null;
    clearTimeout(followUpRef.current);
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
