import { useCallback, useEffect, useRef, useState } from "react";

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
 * ドラッグ中のみ window へ補助ガード（capture 段階 Escape、blur、pointer フォールバック）を登録する。
 * 返された cleanup 関数は冪等であり、複数回呼んでも安全。
 */
export function attachActiveDragWindowGuards(options: ActiveDragWindowGuardOptions): () => void {
  const win = resolveWindowTarget(options.windowTarget);
  if (!win) return () => {};

  let disposed = false;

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

interface ActiveRangeDragRecord<TExtra> {
  readonly key: string;
  readonly pointerId: number;
  readonly originValue: number;
  draftValue: number;
  readonly target: PointerCaptureTargetLike | null;
  readonly extra: TExtra;
  readonly onCommit: (nextValue: number, originValue: number, extra: TExtra) => void;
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
 * - 左クリックドラッグ中: ローカル仮表示だけ更新し、ストア/IPC/親への確定は 0 回。
 * - `pointerup`: 開始値から変化していれば 1 回だけ確定（元位置戻し・無変更は 0 回）。
 * - `Escape`（非変換中）/ `pointercancel` / `lostpointercapture` / `window blur` / 破棄 / cancelAll:
 *   モーダルを閉じずにドラッグだけ取り消し、開始値へ復元（0 回確定）。
 * - ドラッグを伴わない `onChange`（キーボード操作や自動テスト入力）: 即座に確定。
 */
export function useStudioRangeSliderDrafts<TExtra = undefined>() {
  const [draftEntry, setDraftEntry] = useState<{ key: string; value: number } | null>(null);
  const activeRef = useRef<ActiveRangeDragRecord<TExtra> | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressedKeyRef = useRef<string | null>(null);
  const cleanupSuppressRef = useRef<(() => void) | null>(null);

  const clearSuppressed = useCallback(() => {
    suppressedKeyRef.current = null;
    const prev = cleanupSuppressRef.current;
    cleanupSuppressRef.current = null;
    prev?.();
  }, []);

  const detachActive = useCallback((): ActiveRangeDragRecord<TExtra> | null => {
    const prev = activeRef.current;
    const prevCleanup = cleanupRef.current;
    activeRef.current = null;
    cleanupRef.current = null;
    prevCleanup?.();
    return prev;
  }, []);

  const cancelActive = useCallback(
    (expectedPointerId?: number, suppressTrailingChanges = false) => {
      const current = activeRef.current;
      if (!current) return false;
      if (expectedPointerId !== undefined && current.pointerId !== expectedPointerId) {
        return false;
      }
      const prev = detachActive();
      if (!prev) return false;
      setDraftEntry(null);
      if (suppressTrailingChanges) {
        clearSuppressed();
        suppressedKeyRef.current = prev.key;
        const win = resolveWindowTarget();
        if (win) {
          const releaseSuppress: EventListener = () => {
            clearSuppressed();
          };
          win.addEventListener("pointerup", releaseSuppress);
          win.addEventListener("pointercancel", releaseSuppress);
          win.addEventListener("blur", releaseSuppress);
          cleanupSuppressRef.current = () => {
            win.removeEventListener("pointerup", releaseSuppress);
            win.removeEventListener("pointercancel", releaseSuppress);
            win.removeEventListener("blur", releaseSuppress);
          };
        }
      }
      tryReleasePointerCaptureSafe(prev.target, prev.pointerId);
      return true;
    },
    [clearSuppressed, detachActive],
  );

  const commitActive = useCallback(
    (expectedPointerId: number) => {
      const current = activeRef.current;
      if (!current || current.pointerId !== expectedPointerId) return false;
      const prev = detachActive();
      if (!prev) return false;
      setDraftEntry(null);
      tryReleasePointerCaptureSafe(prev.target, prev.pointerId);
      if (Math.abs(prev.draftValue - prev.originValue) > 1e-9) {
        prev.onCommit(prev.draftValue, prev.originValue, prev.extra);
        return true;
      }
      return false;
    },
    [detachActive],
  );

  useEffect(() => {
    return () => {
      const prev = detachActive();
      clearSuppressed();
      if (prev) {
        tryReleasePointerCaptureSafe(prev.target, prev.pointerId);
      }
    };
  }, [clearSuppressed, detachActive]);

  const getValue = useCallback(
    (key: string, committedValue: number): number => {
      if (draftEntry && draftEntry.key === key) return draftEntry.value;
      return committedValue;
    },
    [draftEntry],
  );

  const isKeyDragging = useCallback((key: string): boolean => activeRef.current?.key === key, []);

  const isAnyDragging = useCallback((): boolean => activeRef.current !== null, []);

  const bindRange = useCallback(
    (
      key: string,
      originValue: number,
      extra: TExtra,
      onCommit: (nextValue: number, originValue: number, extra: TExtra) => void,
    ): StudioRangeSliderBinding => ({
      onPointerDown: (event) => {
        if (!isPrimaryPointerEvent(event)) return;
        if (suppressedKeyRef.current === key) clearSuppressed();
        if (activeRef.current !== null) return;
        const target = event.currentTarget;
        const record: ActiveRangeDragRecord<TExtra> = {
          key,
          pointerId: event.pointerId,
          originValue,
          draftValue: originValue,
          target,
          extra,
          onCommit,
        };
        activeRef.current = record;
        setDraftEntry({ key, value: originValue });
        cleanupRef.current = attachActiveDragWindowGuards({
          onEscapeCancel: () => {
            cancelActive(undefined, true);
          },
          onBlurCancel: () => {
            cancelActive(undefined, false);
          },
          onPointerUp: (winEvent) => {
            if (activeRef.current?.pointerId === winEvent.pointerId) {
              commitActive(winEvent.pointerId);
            }
          },
          onPointerCancel: (winEvent) => {
            if (activeRef.current?.pointerId === winEvent.pointerId) {
              cancelActive(winEvent.pointerId, false);
            }
          },
        });
        trySetPointerCaptureSafe(target, event.pointerId);
      },
      onChange: (event) => {
        if (suppressedKeyRef.current === key) return;
        const nextVal = Number(event.target.value);
        if (!Number.isFinite(nextVal)) return;
        const current = activeRef.current;
        if (current && current.key === key) {
          current.draftValue = nextVal;
          setDraftEntry({ key, value: nextVal });
          return;
        }
        if (Math.abs(nextVal - originValue) > 1e-9) {
          onCommit(nextVal, originValue, extra);
        }
      },
      onPointerUp: (event) => {
        commitActive(event.pointerId);
      },
      onPointerCancel: (event) => {
        cancelActive(event.pointerId, false);
      },
      onLostPointerCapture: (event) => {
        cancelActive(event.pointerId, false);
      },
      onKeyDown: (event) => {
        if (isImeComposingStudioKey(event)) return;
        if (suppressedKeyRef.current === key) {
          clearSuppressed();
        }
      },
    }),
    [cancelActive, clearSuppressed, commitActive],
  );

  return {
    getValue,
    isKeyDragging,
    isAnyDragging,
    cancelActive,
    bindRange,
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
 * 既存契約（onMouseDown / e.target === e.currentTarget）との互換性を維持するため onMouseDown も提供する。
 */
export function useStudioBackdropCloseGuard(
  open: boolean,
  onCloseRef: React.MutableRefObject<() => void>,
): StudioBackdropCloseGuard {
  const pressedPointerIdRef = useRef<number | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  const reset = useCallback(() => {
    pressedPointerIdRef.current = null;
    const prev = cleanupRef.current;
    cleanupRef.current = null;
    prev?.();
  }, []);

  useEffect(() => {
    if (!open) reset();
    return reset;
  }, [open, reset]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!isPrimaryPointerEvent(event) || event.target !== event.currentTarget) {
        reset();
        return;
      }
      if (pressedPointerIdRef.current !== null) return;
      pressedPointerIdRef.current = event.pointerId;
      const win = resolveWindowTarget();
      if (win) {
        const handleClear: EventListener = () => reset();
        win.addEventListener("blur", handleClear);
        cleanupRef.current = () => {
          win.removeEventListener("blur", handleClear);
        };
      }
    },
    [reset],
  );

  const onPointerUp = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const tracked = pressedPointerIdRef.current;
      if (tracked === null || tracked !== event.pointerId) return;
      const shouldClose = isPrimaryPointerEvent(event) && event.target === event.currentTarget;
      reset();
      if (shouldClose) {
        onCloseRef.current();
      }
    },
    [onCloseRef, reset],
  );

  const onPointerCancel = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (pressedPointerIdRef.current === event.pointerId) {
        reset();
      }
    },
    [reset],
  );

  const onMouseDown = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (e.target === e.currentTarget && e.button !== 0) {
        reset();
      }
    },
    [reset],
  );

  return {
    onPointerDown,
    onPointerUp,
    onPointerCancel,
    onMouseDown,
    reset,
  };
}
