import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { registerModalEscapeHandler } from "./useStudioShortcuts";

export interface ImeKeyEventLike {
  readonly key?: string;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
  };
}

export interface PrimaryPointerEventLike {
  readonly button?: number;
}

export interface PointerCaptureTargetLike {
  setPointerCapture?: (pointerId: number) => void;
  hasPointerCapture?: (pointerId: number) => boolean;
  releasePointerCapture?: (pointerId: number) => void;
}

export interface ActiveDragWindowTargetLike {
  addEventListener: (
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ) => void;
  removeEventListener: (
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ) => void;
}

export function isImeComposingStudioKey(event: ImeKeyEventLike): boolean {
  if (event.isComposing || event.nativeEvent?.isComposing) return true;
  if (event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return true;
  return false;
}

export function isPrimaryPointerEvent(event: PrimaryPointerEventLike): boolean {
  if (typeof event.button !== "number") return true;
  return event.button === 0;
}

export function trySetPointerCaptureSafe(
  target: PointerCaptureTargetLike | null | undefined,
  pointerId: number,
): boolean {
  if (!target || typeof target.setPointerCapture !== "function") return false;
  try {
    target.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

export function tryReleasePointerCaptureSafe(
  target: PointerCaptureTargetLike | null | undefined,
  pointerId: number,
): boolean {
  if (!target || typeof target.releasePointerCapture !== "function") return false;
  try {
    if (typeof target.hasPointerCapture === "function" && !target.hasPointerCapture(pointerId)) {
      return false;
    }
    target.releasePointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

export interface ActiveDragWindowGuardOptions {
  readonly windowTarget?: ActiveDragWindowTargetLike | null;
  /**
   * ドラッグ中にモーダルの Escape スタックより先に Esc を受け取るか（既定: true）。
   * 長時間待機するスポイトモード等では false にして isStudioBlockingModalOpen の誤点灯を避ける。
   */
  readonly preemptModalEscape?: boolean;
  readonly registerModalEscape?: (onEscape: () => void) => () => void;
  readonly onEscapeCancel: () => void;
  readonly onBlurCancel: () => void;
  readonly onPointerMove?: (event: PointerEvent) => void;
  readonly onPointerUp?: (event: PointerEvent) => void;
  readonly onPointerCancel?: (event: PointerEvent) => void;
}

function resolveWindowTarget(
  explicit?: ActiveDragWindowTargetLike | null,
): ActiveDragWindowTargetLike | null {
  if (explicit !== undefined) return explicit;
  if (typeof window !== "undefined") return window;
  return null;
}

/**
 * ドラッグ中のみ window へ補助ガード（LIFO モーダル Escape 先取り、capture 段階 Escape、blur、pointer フォールバック）を登録する。
 * 返された cleanup 関数は冪等であり、複数回呼んでも安全。
 */
export function attachActiveDragWindowGuards(options: ActiveDragWindowGuardOptions): () => void {
  const win = resolveWindowTarget(options.windowTarget);
  const shouldPreemptModal = options.preemptModalEscape !== false;
  const registerEscape =
    options.registerModalEscape ??
    (shouldPreemptModal && options.windowTarget === undefined ? registerModalEscapeHandler : null);

  let disposed = false;

  const unregisterModalEscape =
    shouldPreemptModal && registerEscape
      ? registerEscape(() => {
          if (disposed) return;
          options.onEscapeCancel();
        })
      : null;

  if (!win) {
    return () => {
      if (disposed) return;
      disposed = true;
      unregisterModalEscape?.();
    };
  }

  const handleKeyDown: EventListener = (rawEvent) => {
    const event = rawEvent as KeyboardEvent;
    if (event.key !== "Escape") return;
    if (isImeComposingStudioKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    options.onEscapeCancel();
  };

  const handleBlur: EventListener = () => {
    options.onBlurCancel();
  };

  const handleMove: EventListener = (rawEvent) => {
    options.onPointerMove?.(rawEvent as PointerEvent);
  };

  const handleUp: EventListener = (rawEvent) => {
    options.onPointerUp?.(rawEvent as PointerEvent);
  };

  const handleCancel: EventListener = (rawEvent) => {
    options.onPointerCancel?.(rawEvent as PointerEvent);
  };

  win.addEventListener("keydown", handleKeyDown, true);
  win.addEventListener("blur", handleBlur);
  if (options.onPointerMove) win.addEventListener("pointermove", handleMove);
  if (options.onPointerUp) win.addEventListener("pointerup", handleUp);
  if (options.onPointerCancel) win.addEventListener("pointercancel", handleCancel);

  return () => {
    if (disposed) return;
    disposed = true;
    unregisterModalEscape?.();
    win.removeEventListener("keydown", handleKeyDown, true);
    win.removeEventListener("blur", handleBlur);
    if (options.onPointerMove) win.removeEventListener("pointermove", handleMove);
    if (options.onPointerUp) win.removeEventListener("pointerup", handleUp);
    if (options.onPointerCancel) win.removeEventListener("pointercancel", handleCancel);
  };
}

export interface StudioDragSession<TSnapshot, TDraft> {
  readonly pointerId: number;
  readonly origin: TSnapshot;
  draft: TDraft;
  readonly target: PointerCaptureTargetLike | null;
}

export interface StudioDragSessionControllerOptions<TSnapshot, TDraft> {
  readonly windowTarget?: ActiveDragWindowTargetLike | null;
  readonly preemptModalEscape?: boolean;
  readonly registerModalEscape?: (onEscape: () => void) => () => void;
  readonly hasChanged: (origin: TSnapshot, draft: TDraft) => boolean;
  readonly onCommit: (draft: TDraft, origin: TSnapshot) => void;
  readonly onCancel?: (origin: TSnapshot) => void;
  readonly onRestore?: (origin: TSnapshot) => void;
  readonly onWindowPointerMove?: (
    event: PointerEvent,
    session: StudioDragSession<TSnapshot, TDraft>,
  ) => void;
}

export interface StudioDragCommitResult<TSnapshot, TDraft> {
  readonly committed: boolean;
  readonly draft: TDraft | null;
  readonly origin: TSnapshot | null;
}

export interface StudioDragSessionController<TSnapshot, TDraft> {
  begin: (params: {
    readonly pointerId: number;
    readonly button?: number;
    readonly origin: TSnapshot;
    readonly initialDraft: TDraft;
    readonly target?: PointerCaptureTargetLike | null;
  }) => boolean;
  update: (pointerId: number, nextDraft: TDraft) => boolean;
  commit: (pointerId: number) => StudioDragCommitResult<TSnapshot, TDraft>;
  cancel: (expectedPointerId?: number) => boolean;
  dispose: () => void;
  isActive: () => boolean;
  getActive: () => StudioDragSession<TSnapshot, TDraft> | null;
  getDraft: () => TDraft | null;
}

/**
 * 同期参照・主ボタン限定・pointerId 照合・再入安全解放・Capture 失敗フォールバック・
 * 無変更 0 コミットを一貫して保証するドラッグセッション制御器。
 */
export function createStudioDragSessionController<TSnapshot, TDraft>(
  options: StudioDragSessionControllerOptions<TSnapshot, TDraft>,
): StudioDragSessionController<TSnapshot, TDraft> {
  let active: StudioDragSession<TSnapshot, TDraft> | null = null;
  let cleanupGuards: (() => void) | null = null;

  const detachAndClear = (): StudioDragSession<TSnapshot, TDraft> | null => {
    const prev = active;
    const prevCleanup = cleanupGuards;
    active = null;
    cleanupGuards = null;
    prevCleanup?.();
    return prev;
  };

  const controller: StudioDragSessionController<TSnapshot, TDraft> = {
    begin({ pointerId, button, origin, initialDraft, target = null }) {
      if (!isPrimaryPointerEvent({ button })) return false;
      if (active !== null) return false;

      const session: StudioDragSession<TSnapshot, TDraft> = {
        pointerId,
        origin,
        draft: initialDraft,
        target,
      };
      active = session;
      cleanupGuards = attachActiveDragWindowGuards({
        windowTarget: options.windowTarget,
        preemptModalEscape: options.preemptModalEscape,
        registerModalEscape: options.registerModalEscape,
        onEscapeCancel: () => {
          controller.cancel();
        },
        onBlurCancel: () => {
          controller.cancel();
        },
        onPointerMove: options.onWindowPointerMove
          ? (event) => {
              if (!active || active.pointerId !== event.pointerId) return;
              options.onWindowPointerMove?.(event, active);
            }
          : undefined,
        onPointerUp: (event) => {
          if (!active || active.pointerId !== event.pointerId) return;
          controller.commit(event.pointerId);
        },
        onPointerCancel: (event) => {
          if (!active || active.pointerId !== event.pointerId) return;
          controller.cancel(event.pointerId);
        },
      });
      trySetPointerCaptureSafe(target, pointerId);
      return true;
    },

    update(pointerId, nextDraft) {
      if (!active || active.pointerId !== pointerId) return false;
      active.draft = nextDraft;
      return true;
    },

    commit(pointerId) {
      if (!active || active.pointerId !== pointerId) {
        return { committed: false, draft: null, origin: null };
      }
      const prev = detachAndClear();
      if (!prev) return { committed: false, draft: null, origin: null };
      tryReleasePointerCaptureSafe(prev.target, prev.pointerId);

      const changed = options.hasChanged(prev.origin, prev.draft);
      if (changed) {
        options.onCommit(prev.draft, prev.origin);
      } else {
        options.onRestore?.(prev.origin);
      }
      return { committed: changed, draft: prev.draft, origin: prev.origin };
    },

    cancel(expectedPointerId) {
      if (!active) return false;
      if (expectedPointerId !== undefined && active.pointerId !== expectedPointerId) {
        return false;
      }
      const prev = detachAndClear();
      if (!prev) return false;
      tryReleasePointerCaptureSafe(prev.target, prev.pointerId);
      options.onCancel?.(prev.origin);
      return true;
    },

    dispose() {
      const prev = detachAndClear();
      if (!prev) return;
      tryReleasePointerCaptureSafe(prev.target, prev.pointerId);
    },

    isActive() {
      return active !== null;
    },

    getActive() {
      return active;
    },

    getDraft() {
      return active ? active.draft : null;
    },
  };

  return controller;
}

export interface RangeSliderDraftEntry {
  readonly key: string;
  readonly value: number;
}

interface ActiveRangeDragRecord<TExtra> {
  readonly key: string;
  readonly pointerId: number;
  readonly originValue: number;
  draftValue: number;
  readonly target: PointerCaptureTargetLike | null;
  readonly extra: TExtra;
  readonly onCommit: (nextValue: number, originValue: number, extra: TExtra) => void;
}

export interface RangeSliderDraftControllerOptions {
  readonly windowTarget?: ActiveDragWindowTargetLike | null;
  readonly registerModalEscape?: (onEscape: () => void) => () => void;
  readonly onDraftChange?: (entry: RangeSliderDraftEntry | null) => void;
}

export interface RangeSliderDraftController<TExtra> {
  beginDrag: (params: {
    readonly key: string;
    readonly pointerId: number;
    readonly button?: number;
    readonly originValue: number;
    readonly extra: TExtra;
    readonly target?: PointerCaptureTargetLike | null;
    readonly onCommit: (nextValue: number, originValue: number, extra: TExtra) => void;
  }) => boolean;
  change: (params: {
    readonly key: string;
    readonly value: number;
    readonly originValue: number;
    readonly extra: TExtra;
    readonly onCommit: (nextValue: number, originValue: number, extra: TExtra) => void;
  }) => boolean;
  commitDrag: (expectedPointerId: number) => boolean;
  cancelDrag: (expectedPointerId?: number, suppressTrailingChanges?: boolean) => boolean;
  handleKeyDown: (key: string, event: ImeKeyEventLike) => void;
  isKeyDragging: (key: string) => boolean;
  isAnyDragging: () => boolean;
  isKeySuppressed: (key: string) => boolean;
  getDraftEntry: () => RangeSliderDraftEntry | null;
  dispose: () => void;
}

/**
 * `<input type="range">` 用の同期ドラフト集約・中断復元ステートマシン（React 非依存）。
 */
export function createRangeSliderDraftController<TExtra = undefined>(
  options: RangeSliderDraftControllerOptions = {},
): RangeSliderDraftController<TExtra> {
  let active: ActiveRangeDragRecord<TExtra> | null = null;
  let cleanupGuards: (() => void) | null = null;
  let suppressedKey: string | null = null;
  let cleanupSuppress: (() => void) | null = null;
  let draftEntry: RangeSliderDraftEntry | null = null;

  const setDraft = (next: RangeSliderDraftEntry | null) => {
    draftEntry = next;
    options.onDraftChange?.(next);
  };

  const clearSuppressed = () => {
    suppressedKey = null;
    const prev = cleanupSuppress;
    cleanupSuppress = null;
    prev?.();
  };

  const detachActive = (): ActiveRangeDragRecord<TExtra> | null => {
    const prev = active;
    const prevCleanup = cleanupGuards;
    active = null;
    cleanupGuards = null;
    prevCleanup?.();
    return prev;
  };

  const cancelDrag = (expectedPointerId?: number, suppressTrailingChanges = false): boolean => {
    if (!active) return false;
    if (expectedPointerId !== undefined && active.pointerId !== expectedPointerId) {
      return false;
    }
    const prev = detachActive();
    if (!prev) return false;
    setDraft(null);
    if (suppressTrailingChanges) {
      clearSuppressed();
      suppressedKey = prev.key;
      const win = resolveWindowTarget(options.windowTarget);
      if (win) {
        const releaseSuppress: EventListener = () => {
          clearSuppressed();
        };
        win.addEventListener("pointerup", releaseSuppress);
        win.addEventListener("pointercancel", releaseSuppress);
        win.addEventListener("blur", releaseSuppress);
        win.addEventListener("pointerdown", releaseSuppress, true);
        cleanupSuppress = () => {
          win.removeEventListener("pointerup", releaseSuppress);
          win.removeEventListener("pointercancel", releaseSuppress);
          win.removeEventListener("blur", releaseSuppress);
          win.removeEventListener("pointerdown", releaseSuppress, true);
        };
      }
    }
    tryReleasePointerCaptureSafe(prev.target, prev.pointerId);
    return true;
  };

  const commitDrag = (expectedPointerId: number): boolean => {
    if (!active || active.pointerId !== expectedPointerId) return false;
    const prev = detachActive();
    if (!prev) return false;
    setDraft(null);
    tryReleasePointerCaptureSafe(prev.target, prev.pointerId);
    if (Math.abs(prev.draftValue - prev.originValue) > 1e-9) {
      prev.onCommit(prev.draftValue, prev.originValue, prev.extra);
      return true;
    }
    return false;
  };

  return {
    beginDrag({ key, pointerId, button, originValue, extra, target = null, onCommit }) {
      if (!isPrimaryPointerEvent({ button })) return false;
      if (suppressedKey === key) clearSuppressed();
      if (active !== null) return false;
      active = {
        key,
        pointerId,
        originValue,
        draftValue: originValue,
        target,
        extra,
        onCommit,
      };
      setDraft({ key, value: originValue });
      cleanupGuards = attachActiveDragWindowGuards({
        windowTarget: options.windowTarget,
        registerModalEscape: options.registerModalEscape,
        onEscapeCancel: () => {
          cancelDrag(undefined, true);
        },
        onBlurCancel: () => {
          cancelDrag(undefined, false);
        },
        onPointerUp: (winEvent) => {
          if (active?.pointerId === winEvent.pointerId) {
            commitDrag(winEvent.pointerId);
          }
        },
        onPointerCancel: (winEvent) => {
          if (active?.pointerId === winEvent.pointerId) {
            cancelDrag(winEvent.pointerId, false);
          }
        },
      });
      trySetPointerCaptureSafe(target, pointerId);
      return true;
    },

    change({ key, value, originValue, extra, onCommit }) {
      if (suppressedKey === key) return false;
      if (!Number.isFinite(value)) return false;
      if (active && active.key === key) {
        active.draftValue = value;
        setDraft({ key, value });
        return false;
      }
      if (Math.abs(value - originValue) > 1e-9) {
        onCommit(value, originValue, extra);
        return true;
      }
      return false;
    },

    commitDrag,
    cancelDrag,

    handleKeyDown(key, event) {
      if (isImeComposingStudioKey(event)) return;
      if (suppressedKey === key) {
        clearSuppressed();
      }
    },

    isKeyDragging(key) {
      return active?.key === key;
    },

    isAnyDragging() {
      return active !== null;
    },

    isKeySuppressed(key) {
      return suppressedKey === key;
    },

    getDraftEntry() {
      return draftEntry;
    },

    dispose() {
      const prev = detachActive();
      clearSuppressed();
      setDraft(null);
      if (prev) {
        tryReleasePointerCaptureSafe(prev.target, prev.pointerId);
      }
    },
  };
}

export interface StudioRangeSliderBinding {
  readonly onPointerDown: (event: React.PointerEvent<HTMLInputElement>) => void;
  readonly onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  readonly onPointerUp: (event: React.PointerEvent<HTMLInputElement>) => void;
  readonly onPointerCancel: (event: React.PointerEvent<HTMLInputElement>) => void;
  readonly onLostPointerCapture: (event: React.PointerEvent<HTMLInputElement>) => void;
  readonly onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * `<input type="range">` 用の同期ドラフト集約・中断復元フック。
 */
export function useStudioRangeSliderDrafts<TExtra = undefined>() {
  const [draftEntry, setDraftEntry] = useState<RangeSliderDraftEntry | null>(null);
  const controllerRef = useRef<RangeSliderDraftController<TExtra> | null>(null);

  if (!controllerRef.current) {
    controllerRef.current = createRangeSliderDraftController<TExtra>({
      onDraftChange: (entry) => setDraftEntry(entry),
    });
  }

  useEffect(() => {
    return () => {
      controllerRef.current?.dispose();
    };
  }, []);

  const getValue = useCallback(
    (key: string, committedValue: number): number => {
      if (draftEntry && draftEntry.key === key) return draftEntry.value;
      return committedValue;
    },
    [draftEntry],
  );

  const isKeyDragging = useCallback(
    (key: string): boolean => controllerRef.current?.isKeyDragging(key) ?? false,
    [],
  );

  const isAnyDragging = useCallback(
    (): boolean => controllerRef.current?.isAnyDragging() ?? false,
    [],
  );

  const cancelActive = useCallback(
    (expectedPointerId?: number, suppressTrailingChanges = false): boolean =>
      controllerRef.current?.cancelDrag(expectedPointerId, suppressTrailingChanges) ?? false,
    [],
  );

  const bindRange = useCallback(
    (
      key: string,
      originValue: number,
      extra: TExtra,
      onCommit: (nextValue: number, originValue: number, extra: TExtra) => void,
    ): StudioRangeSliderBinding => ({
      onPointerDown: (event) => {
        controllerRef.current?.beginDrag({
          key,
          pointerId: event.pointerId,
          button: event.button,
          originValue,
          extra,
          target: event.currentTarget,
          onCommit,
        });
      },
      onChange: (event) => {
        controllerRef.current?.change({
          key,
          value: Number(event.target.value),
          originValue,
          extra,
          onCommit,
        });
      },
      onPointerUp: (event) => {
        controllerRef.current?.commitDrag(event.pointerId);
      },
      onPointerCancel: (event) => {
        controllerRef.current?.cancelDrag(event.pointerId, false);
      },
      onLostPointerCapture: (event) => {
        controllerRef.current?.cancelDrag(event.pointerId, false);
      },
      onKeyDown: (event) => {
        controllerRef.current?.handleKeyDown(key, event);
      },
    }),
    [],
  );

  return useMemo(
    () => ({
      getValue,
      isKeyDragging,
      isAnyDragging,
      cancelActive,
      bindRange,
    }),
    [bindRange, cancelActive, getValue, isAnyDragging, isKeyDragging],
  );
}

export interface BackdropCloseGuardController {
  pointerDown: (params: {
    readonly pointerId: number;
    readonly button?: number;
    readonly isBackdropTarget: boolean;
  }) => void;
  pointerUp: (params: {
    readonly pointerId: number;
    readonly button?: number;
    readonly isBackdropTarget: boolean;
  }) => boolean;
  pointerCancel: (pointerId: number) => void;
  mouseDown: (params: { readonly button?: number; readonly isBackdropTarget: boolean }) => void;
  reset: () => void;
  isPressed: () => boolean;
}

/**
 * モーダル背景の誤閉じ防止ステートマシン（React 非依存）。
 * 押下中は window の blur / pointerup / pointercancel も監視し、背景外解放時の残留を防ぐ。
 */
export function createBackdropCloseGuardController(options: {
  readonly windowTarget?: ActiveDragWindowTargetLike | null;
  readonly onClose: () => void;
}): BackdropCloseGuardController {
  let pressedPointerId: number | null = null;
  let cleanupWindow: (() => void) | null = null;

  const reset = () => {
    pressedPointerId = null;
    const prev = cleanupWindow;
    cleanupWindow = null;
    prev?.();
  };

  return {
    pointerDown({ pointerId, button, isBackdropTarget }) {
      if (!isPrimaryPointerEvent({ button }) || !isBackdropTarget) {
        reset();
        return;
      }
      if (pressedPointerId !== null) return;
      pressedPointerId = pointerId;
      const win = resolveWindowTarget(options.windowTarget);
      if (win) {
        const handleBlur: EventListener = () => reset();
        const handleWinUpOrCancel: EventListener = (rawEvent) => {
          const evt = rawEvent as PointerEvent;
          if (pressedPointerId === evt.pointerId) {
            reset();
          }
        };
        win.addEventListener("blur", handleBlur);
        win.addEventListener("pointerup", handleWinUpOrCancel);
        win.addEventListener("pointercancel", handleWinUpOrCancel);
        cleanupWindow = () => {
          win.removeEventListener("blur", handleBlur);
          win.removeEventListener("pointerup", handleWinUpOrCancel);
          win.removeEventListener("pointercancel", handleWinUpOrCancel);
        };
      }
    },

    pointerUp({ pointerId, button, isBackdropTarget }) {
      if (pressedPointerId === null || pressedPointerId !== pointerId) return false;
      const shouldClose = isPrimaryPointerEvent({ button }) && isBackdropTarget;
      reset();
      if (shouldClose) {
        options.onClose();
        return true;
      }
      return false;
    },

    pointerCancel(pointerId) {
      if (pressedPointerId === pointerId) {
        reset();
      }
    },

    mouseDown({ button, isBackdropTarget }) {
      if (isBackdropTarget && !isPrimaryPointerEvent({ button })) {
        reset();
      }
    },

    reset,

    isPressed() {
      return pressedPointerId !== null;
    },
  };
}

export interface StudioBackdropCloseGuard {
  readonly onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: React.PointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: React.PointerEvent<HTMLElement>) => void;
  readonly onMouseDown: (event: React.MouseEvent<HTMLElement>) => void;
  readonly reset: () => void;
}

/**
 * モーダル背景の誤閉じ防止フック（左主ボタン押下と同一 pointerId の背景解放のみ閉じる）。
 */
export function useStudioBackdropCloseGuard(
  open: boolean,
  onCloseRef: React.MutableRefObject<() => void>,
): StudioBackdropCloseGuard {
  const controllerRef = useRef<BackdropCloseGuardController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createBackdropCloseGuardController({
      onClose: () => onCloseRef.current(),
    });
  }

  const reset = useCallback(() => {
    controllerRef.current?.reset();
  }, []);

  useEffect(() => {
    if (!open) reset();
    return reset;
  }, [open, reset]);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    controllerRef.current?.pointerDown({
      pointerId: event.pointerId,
      button: event.button,
      isBackdropTarget: event.target === event.currentTarget,
    });
  }, []);

  const onPointerUp = useCallback((event: React.PointerEvent<HTMLElement>) => {
    controllerRef.current?.pointerUp({
      pointerId: event.pointerId,
      button: event.button,
      isBackdropTarget: event.target === event.currentTarget,
    });
  }, []);

  const onPointerCancel = useCallback((event: React.PointerEvent<HTMLElement>) => {
    controllerRef.current?.pointerCancel(event.pointerId);
  }, []);

  const onMouseDown = useCallback((e: React.MouseEvent<HTMLElement>) => {
    controllerRef.current?.mouseDown({
      button: e.button,
      isBackdropTarget: e.target === e.currentTarget,
    });
  }, []);

  return useMemo(
    () => ({
      onPointerDown,
      onPointerUp,
      onPointerCancel,
      onMouseDown,
      reset,
    }),
    [onMouseDown, onPointerCancel, onPointerDown, onPointerUp, reset],
  );
}
