/**
 * タイムライン・音声・色調整・立体編集・共有インスペクタで共通利用する
 * ポインターキャプチャ安全操作・アクティブドラッグ中断監視（モーダル Esc 先取り対応）・
 * 日本語 IME 変換判定・全角対応数値入力正規化。
 */

import { registerModalEscapeHandler } from "./useStudioShortcuts";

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

export function normalizeNumericDraftText(raw: string): string {
  return raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/[＋]/g, "+")
    .replace(/[－ー]/g, "-");
}

export function parseClampedStepNumber(
  rawText: string,
  min: number,
  max: number,
  step: number,
  precision: number,
): number | null {
  const normalized = normalizeNumericDraftText(rawText);
  if (normalized.length === 0) return null;
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) return null;
  const safeMax = Math.max(min, max);
  const clamped = Math.max(min, Math.min(safeMax, parsed));
  const quantized = step > 0 ? Math.round(clamped / step) * step : clamped;
  const safeQuantized = Math.max(min, Math.min(safeMax, quantized));
  return Number(safeQuantized.toFixed(Math.max(precision, 3)));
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

export type DragAbortReason = "escape" | "blur";

export interface ActiveDragAbortListenerOptions {
  readonly onCancel: (reason: DragAbortReason) => void;
  /**
   * 既定 `true`。`useStudioShortcuts` が登録したアプリ内モーダルの LIFO `Escape` スタックに
   * 優先登録し、ドラッグ中／数値入力中の `Escape` でモーダル閉鎖を先取りする。
   */
  readonly preemptModalEscape?: boolean;
}

/**
 * ドラッグ中・編集中のみ `window` の `blur` と capture フェーズ `Escape`（および既定で
 * モーダル LIFO `Escape` 先取りスタック）を監視し、中断時は 1 回だけ `onCancel` を呼ぶ。
 * `triggerCancel` は `onCancel()` 実行前に先取り登録とリスナーを同期解除する。
 * IME 変換中の `Escape` は変換取消を優先して素通りさせる。
 */
export function attachActiveDragAbortListeners(
  options: ActiveDragAbortListenerOptions,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  let settled = false;
  let unregisterModalEscape: (() => void) | null = null;
  let listenersAttached = false;

  const detachAll = () => {
    if (unregisterModalEscape) {
      const unregister = unregisterModalEscape;
      unregisterModalEscape = null;
      unregister();
    }
    if (listenersAttached) {
      listenersAttached = false;
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleBlur);
    }
  };

  const triggerCancel = (reason: DragAbortReason) => {
    if (settled) return;
    settled = true;
    // onCancel が cleanup を呼ばない／遅延する／例外を投げても
    // 次の Escape で背後モーダルが閉じられるよう先に同期解除する。
    detachAll();
    options.onCancel(reason);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (isImeComposingKeyEvent(event)) return;
    event.preventDefault();
    event.stopPropagation();
    triggerCancel("escape");
  };

  const handleBlur = () => {
    triggerCancel("blur");
  };

  if (options.preemptModalEscape !== false) {
    unregisterModalEscape = registerModalEscapeHandler(() => triggerCancel("escape"));
  }
  window.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("blur", handleBlur);
  listenersAttached = true;

  return () => {
    settled = true;
    detachAll();
  };
}
