import {
  attachActiveDragAbortListeners,
  matchesActivePointerId,
  parseClampedStepNumber,
} from "./pointerImeGuards";

const SLIDER_EPSILON = 1e-6;

const NON_COMMIT_RANGE_KEYS = new Set([
  "Tab",
  "Shift",
  "Alt",
  "Control",
  "Meta",
  "Escape",
  "Enter",
  "CapsLock",
  "NumLock",
  "ScrollLock",
]);

export function clampSliderValue(
  n: number,
  min: number,
  max: number,
  step: number,
  precision: number,
): number {
  const safeMax = Math.max(min, max);
  const safeN = Number.isFinite(n) ? n : min;
  const clamped = Math.max(min, Math.min(safeMax, safeN));
  const rounded = step > 0 ? Math.round(clamped / step) * step : clamped;
  const bounded = Math.max(min, Math.min(safeMax, rounded));
  const fixed = Number(bounded.toFixed(Math.max(precision, 3)));
  return Object.is(fixed, -0) ? 0 : fixed;
}

export function areSliderValuesEqual(a: number, b: number): boolean {
  return Math.abs(a - b) < SLIDER_EPSILON;
}

export function computeScrubbedSliderValue(
  startVal: number,
  dx: number,
  shiftKey: boolean,
  altKey: boolean,
  min: number,
  max: number,
  step: number,
  precision: number,
): number {
  const sensitivity = shiftKey ? 2.5 : altKey ? 0.2 : 1;
  const span = Math.max(0, max - min);
  return clampSliderValue(startVal + (dx / 160) * span * sensitivity, min, max, step, precision);
}

export interface SliderInteractionConfig {
  min: number;
  max: number;
  step: number;
  precision: number;
  onChange: (next: number) => void;
  onCommit?: (next: number) => void;
  onReleaseScrub?: (pointerId: number, captured: boolean) => void;
  onReleaseRange?: () => void;
}

interface ScrubSession {
  pointerId: number;
  startX: number;
  startVal: number;
  lastVal: number;
  captured: boolean;
  cleanupAbort: () => void;
}

interface RangeSession {
  pointerId: number;
  startVal: number;
  lastVal: number;
  cancelled: boolean;
  cleanupAbort: (() => void) | null;
}

interface EditSession {
  active: boolean;
  settled: boolean;
  startVal: number;
}

export function createSliderInteractionController(initialConfig: SliderInteractionConfig) {
  let config = { ...initialConfig };
  let scrubSession: ScrubSession | null = null;
  let rangeSession: RangeSession | null = null;
  let editSession: EditSession = { active: false, settled: true, startVal: 0 };
  let keyboardPendingCommit: number | null = null;

  const updateConfig = (next: SliderInteractionConfig) => {
    config = { ...next };
  };

  const isScrubbing = () => scrubSession !== null;
  const isRangeDragging = () => rangeSession !== null && !rangeSession.cancelled;

  const finishAbortCleanup = (cleanup: (() => void) | null) => {
    if (cleanup) cleanup();
  };

  const cancelScrub = (pointerId?: number): boolean => {
    const session = scrubSession;
    if (!session) return false;
    if (pointerId !== undefined && !matchesActivePointerId(session.pointerId, pointerId)) {
      return false;
    }
    // 状態クリアを先行させ、直後の lostpointercapture 再入で二重復元しないようにする
    scrubSession = null;
    finishAbortCleanup(session.cleanupAbort);
    config.onReleaseScrub?.(session.pointerId, session.captured);
    if (!areSliderValuesEqual(session.lastVal, session.startVal)) {
      config.onChange(session.startVal);
    }
    return true;
  };

  const startScrub = (
    pointerId: number,
    clientX: number,
    startVal: number,
    button: number,
    captured = false,
  ): boolean => {
    if (button !== 0) return false;
    if (scrubSession) {
      cancelScrub();
    }
    if (rangeSession) {
      cancelRange();
    }
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: () => {
        cancelScrub(pointerId);
      },
    });
    scrubSession = {
      pointerId,
      startX: clientX,
      startVal,
      lastVal: startVal,
      captured,
      cleanupAbort,
    };
    return true;
  };

  const setScrubCaptured = (pointerId: number, captured: boolean): void => {
    if (scrubSession && matchesActivePointerId(scrubSession.pointerId, pointerId)) {
      scrubSession.captured = captured;
    }
  };

  const moveScrub = (
    pointerId: number,
    clientX: number,
    shiftKey: boolean,
    altKey: boolean,
  ): boolean => {
    const session = scrubSession;
    if (!session || !matchesActivePointerId(session.pointerId, pointerId)) return false;
    const dx = clientX - session.startX;
    const next = computeScrubbedSliderValue(
      session.startVal,
      dx,
      shiftKey,
      altKey,
      config.min,
      config.max,
      config.step,
      config.precision,
    );
    if (areSliderValuesEqual(next, session.lastVal)) return false;
    session.lastVal = next;
    config.onChange(next);
    return true;
  };

  const endScrub = (pointerId: number): boolean => {
    const session = scrubSession;
    if (!session || !matchesActivePointerId(session.pointerId, pointerId)) return false;
    scrubSession = null;
    finishAbortCleanup(session.cleanupAbort);
    config.onReleaseScrub?.(session.pointerId, session.captured);
    if (!areSliderValuesEqual(session.lastVal, session.startVal)) {
      config.onCommit?.(session.lastVal);
    }
    return true;
  };

  const cancelRange = (pointerId?: number, terminal = true): boolean => {
    const session = rangeSession;
    if (!session) return false;
    if (pointerId !== undefined && !matchesActivePointerId(session.pointerId, pointerId)) {
      return false;
    }
    if (session.cancelled) {
      if (terminal) {
        rangeSession = null;
        const cleanup = session.cleanupAbort;
        session.cleanupAbort = null;
        finishAbortCleanup(cleanup);
        config.onReleaseRange?.();
        return true;
      }
      return false;
    }
    const cleanup = session.cleanupAbort;
    session.cleanupAbort = null;
    if (terminal) {
      // pointercancel / window blur / dispose 等は以降の pointerup が来ないため即座に破棄する
      rangeSession = null;
      finishAbortCleanup(cleanup);
      config.onReleaseRange?.();
    } else {
      // Escape 時はボタンを押したまま発生し得る後続 change を抑止しつつ pointerup まで保持する
      session.cancelled = true;
      finishAbortCleanup(cleanup);
    }
    if (!areSliderValuesEqual(session.lastVal, session.startVal)) {
      session.lastVal = session.startVal;
      config.onChange(session.startVal);
    }
    return true;
  };

  const clearCancelledRange = (): boolean => {
    if (!rangeSession?.cancelled) return false;
    const cleanup = rangeSession.cleanupAbort;
    rangeSession = null;
    finishAbortCleanup(cleanup);
    config.onReleaseRange?.();
    return true;
  };

  const startRange = (pointerId: number, startVal: number): boolean => {
    if (rangeSession) {
      const prevCleanup = rangeSession.cleanupAbort;
      rangeSession = null;
      finishAbortCleanup(prevCleanup);
      config.onReleaseRange?.();
    }
    if (scrubSession) {
      cancelScrub();
    }
    keyboardPendingCommit = null;
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: (reason) => {
        cancelRange(pointerId, reason === "blur");
      },
    });
    rangeSession = {
      pointerId,
      startVal,
      lastVal: startVal,
      cancelled: false,
      cleanupAbort,
    };
    return true;
  };

  const updateRange = (rawNext: number): boolean => {
    const next = clampSliderValue(rawNext, config.min, config.max, config.step, config.precision);
    if (rangeSession) {
      if (rangeSession.cancelled) return false;
      if (areSliderValuesEqual(next, rangeSession.lastVal)) return false;
      rangeSession.lastVal = next;
      config.onChange(next);
      return true;
    }
    keyboardPendingCommit = next;
    config.onChange(next);
    return true;
  };

  const endRange = (pointerId?: number): boolean => {
    const session = rangeSession;
    if (!session) return false;
    if (pointerId !== undefined && !matchesActivePointerId(session.pointerId, pointerId)) {
      return false;
    }
    rangeSession = null;
    const cleanup = session.cleanupAbort;
    session.cleanupAbort = null;
    finishAbortCleanup(cleanup);
    config.onReleaseRange?.();
    if (!session.cancelled && !areSliderValuesEqual(session.lastVal, session.startVal)) {
      config.onCommit?.(session.lastVal);
      return true;
    }
    return false;
  };

  const handleRangeKeyUp = (key: string): boolean => {
    if (NON_COMMIT_RANGE_KEYS.has(key)) return false;
    if (keyboardPendingCommit === null) return false;
    const pending = keyboardPendingCommit;
    keyboardPendingCommit = null;
    config.onCommit?.(pending);
    return true;
  };

  const flushKeyboardCommit = (): boolean => {
    if (keyboardPendingCommit === null) return false;
    const pending = keyboardPendingCommit;
    keyboardPendingCommit = null;
    config.onCommit?.(pending);
    return true;
  };

  const beginEdit = (startVal: number): void => {
    editSession = { active: true, settled: false, startVal };
  };

  const commitEdit = (rawText: string): boolean => {
    if (!editSession.active || editSession.settled) return false;
    editSession.settled = true;
    editSession.active = false;
    const parsed = parseClampedStepNumber(
      rawText,
      config.min,
      config.max,
      config.step,
      config.precision,
    );
    if (parsed === null) return false;
    if (areSliderValuesEqual(parsed, editSession.startVal)) return false;
    config.onChange(parsed);
    config.onCommit?.(parsed);
    return true;
  };

  const cancelEdit = (): boolean => {
    if (!editSession.active || editSession.settled) return false;
    editSession.settled = true;
    editSession.active = false;
    return true;
  };

  const clearSessionsSilently = () => {
    if (scrubSession) {
      const s = scrubSession;
      scrubSession = null;
      finishAbortCleanup(s.cleanupAbort);
      config.onReleaseScrub?.(s.pointerId, s.captured);
    }
    if (rangeSession) {
      const r = rangeSession;
      rangeSession = null;
      finishAbortCleanup(r.cleanupAbort);
      config.onReleaseRange?.();
    }
    keyboardPendingCommit = null;
    editSession = { active: false, settled: true, startVal: 0 };
  };

  const reset = (currentVal: number, defaultValue: number): boolean => {
    clearSessionsSilently();
    const target = clampSliderValue(
      defaultValue,
      config.min,
      config.max,
      config.step,
      config.precision,
    );
    if (areSliderValuesEqual(currentVal, target)) return false;
    config.onChange(target);
    config.onCommit?.(target);
    return true;
  };

  const dispose = (): void => {
    if (scrubSession) cancelScrub();
    if (rangeSession) {
      cancelRange(undefined, true);
    }
    keyboardPendingCommit = null;
    editSession = { active: false, settled: true, startVal: 0 };
  };

  return {
    updateConfig,
    isScrubbing,
    isRangeDragging,
    startScrub,
    setScrubCaptured,
    moveScrub,
    endScrub,
    cancelScrub,
    startRange,
    updateRange,
    endRange,
    cancelRange,
    clearCancelledRange,
    handleRangeKeyUp,
    flushKeyboardCommit,
    beginEdit,
    commitEdit,
    cancelEdit,
    reset,
    dispose,
  };
}
