/**
 * タイムライン・音声・色調整・立体編集で共通利用する
 * ポインターキャプチャ安全操作・アクティブドラッグ中断監視・日本語 IME 変換判定。
 *
 * NOTE: PR #656 で `useStudioShortcuts.ts` に追加される同名 IME 判定とは
 * 非重複維持のため別モジュールとして切り出している。統合後に一本化可能。
 */

export interface ImeKeyEventLike {
  readonly key?: string;
  readonly keyCode?: number;
  readonly isComposing?: boolean;
  readonly nativeEvent?: {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
  };
}

export function isImeComposingKeyEvent(event: ImeKeyEventLike): boolean {
  return Boolean(
    event.isComposing ||
      event.nativeEvent?.isComposing ||
      event.keyCode === 229 ||
      event.nativeEvent?.keyCode === 229,
  );
}

export interface PointerCaptureTargetLike {
  setPointerCapture?(pointerId: number): void;
  hasPointerCapture?(pointerId: number): boolean;
  releasePointerCapture?(pointerId: number): void;
}

export function trySetPointerCapture(
  target: PointerCaptureTargetLike | null | undefined,
  pointerId: number,
): boolean {
  if (!target?.setPointerCapture) return false;
  try {
    target.setPointerCapture(pointerId);
    return true;
  } catch {
    // 合成イベント・非対応環境ではキャプチャなしで window フォールバックへ委譲する
    return false;
  }
}

export function releasePointerCaptureSafely(
  target: PointerCaptureTargetLike | null | undefined,
  pointerId: number | null,
): void {
  if (!target?.releasePointerCapture || pointerId === null) return;
  try {
    if (!target.hasPointerCapture || target.hasPointerCapture(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
  } catch {
    // 既に解除済み・要素切断済みの例外を吸収する
  }
}

export function matchesActivePointerId(
  activePointerId: number | null,
  eventPointerId: number,
): boolean {
  return activePointerId === null || activePointerId === eventPointerId;
}

export interface ActiveDragAbortListenerOptions {
  readonly onCancel: () => void;
}

/**
 * ドラッグ中のみ `window` の `blur` と capture フェーズ `Escape` を監視し、
 * 中断時は 1 回だけ `onCancel` を呼ぶ。IME 変換中の `Escape` は変換取消を優先して素通りさせる。
 */
export function attachActiveDragAbortListeners(
  options: ActiveDragAbortListenerOptions,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  let settled = false;
  const triggerCancel = () => {
    if (settled) return;
    settled = true;
    options.onCancel();
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (isImeComposingKeyEvent(event)) return;
    event.preventDefault();
    event.stopPropagation();
    triggerCancel();
  };

  const handleBlur = () => {
    triggerCancel();
  };

  window.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("blur", handleBlur);
  return () => {
    settled = true;
    window.removeEventListener("keydown", handleKeyDown, true);
    window.removeEventListener("blur", handleBlur);
  };
}
