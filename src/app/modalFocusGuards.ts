import {
  type ActiveDragWindowTargetLike,
  createBackdropCloseGuardController,
  isPrimaryPointerEvent,
} from "./studioCanvasPointerGuards";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

interface FocusableElementLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  blur?: () => void;
}

/**
 * 文字・数値・検索などのテキスト入力欄であるかを判定する。
 * `checkbox` / `radio` / `range` / `button` / `select` は非変換 Escape で即モーダル閉鎖できるよう除外する。
 */
export function isTextEntryFocusTarget(target: unknown): target is FocusableElementLike {
  if (!target || typeof target !== "object") return false;
  const el = target as FocusableElementLike;
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "TEXTAREA") return true;
  if (tag !== "INPUT") return false;
  const inputType = typeof el.type === "string" ? el.type.toLowerCase() : "text";
  return !NON_TEXT_INPUT_TYPES.has(inputType);
}

/**
 * モーダル内の文字入力要素にフォーカスがある場合だけフォーカスを解除し true を返す。
 * これにより 1 回目の Escape で編集離脱（値保持）、2 回目でモーダル閉鎖の LIFO 順序を統一する。
 */
export function blurFocusedTextEntryInModal(
  modalEl: { contains: (node: Node | null) => boolean } | null | undefined,
  doc?: { activeElement: unknown } | null,
): boolean {
  const resolvedDoc = doc !== undefined ? doc : typeof document !== "undefined" ? document : null;
  if (!modalEl || !resolvedDoc) return false;
  const active = resolvedDoc.activeElement;
  if (!active || !isTextEntryFocusTarget(active)) return false;
  if (!modalEl.contains(active as Node)) return false;
  if (typeof active.blur === "function") {
    active.blur();
    return true;
  }
  return false;
}

export interface LifoSubEditorStack<TId extends string> {
  syncOpen: (id: TId, isOpen: boolean) => void;
  popLatest: () => TId | null;
  peek: () => TId | null;
  clear: () => void;
  size: () => number;
}

/**
 * 同時に開かれうるサブ編集欄の開閉順を後入れ先出し (LIFO) で管理する。
 */
export function createLifoSubEditorStack<TId extends string>(): LifoSubEditorStack<TId> {
  const stack: TId[] = [];

  const remove = (id: TId) => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i] === id) {
        stack.splice(i, 1);
      }
    }
  };

  return {
    syncOpen(id, isOpen) {
      if (!isOpen) {
        remove(id);
        return;
      }
      if (stack[stack.length - 1] === id) return;
      remove(id);
      stack.push(id);
    },

    popLatest() {
      return stack.pop() ?? null;
    },

    peek() {
      return stack.length > 0 ? stack[stack.length - 1] : null;
    },

    clear() {
      stack.length = 0;
    },

    size() {
      return stack.length;
    },
  };
}

export interface DualBackdropCloseGuard {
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
  mouseUp: (params: { readonly button?: number; readonly isBackdropTarget: boolean }) => boolean;
  reset: () => void;
}

/**
 * 既存の `onMouseDown`/`onMouseUp` 契約を維持しつつ、`pointerId` 照合・`pointercancel`・
 * `window blur` 解放・`busy` 再確認・二重閉鎖防止を統合する背景ガード。
 */
export function createDualBackdropCloseGuard(options: {
  readonly windowTarget?: ActiveDragWindowTargetLike | null;
  readonly isBusy: () => boolean;
  readonly onClose: () => void;
  readonly onInvalidateMouseRef?: () => void;
}): DualBackdropCloseGuard {
  let activePointerId: number | null = null;
  let mouseDownOnBackdrop = false;
  let cleanupWindow: (() => void) | null = null;

  const win =
    options.windowTarget !== undefined
      ? options.windowTarget
      : typeof window !== "undefined"
        ? window
        : null;

  const clearWindowListeners = () => {
    const prev = cleanupWindow;
    cleanupWindow = null;
    prev?.();
  };

  const invalidateMouse = () => {
    mouseDownOnBackdrop = false;
    options.onInvalidateMouseRef?.();
  };

  const clearAll = () => {
    activePointerId = null;
    clearWindowListeners();
    invalidateMouse();
  };

  const pointerGuard = createBackdropCloseGuardController({
    windowTarget: win,
    onClose: () => {
      if (options.isBusy()) return;
      options.onClose();
    },
  });

  const ensureWindowListeners = () => {
    if (!win || cleanupWindow) return;
    const handleBlur: EventListener = () => {
      pointerGuard.reset();
      clearAll();
    };
    const handleWinPointerUpOrCancel: EventListener = (rawEvent) => {
      const evt = rawEvent as PointerEvent;
      if (activePointerId !== null && activePointerId === evt.pointerId) {
        clearAll();
      }
    };
    const handleWinMouseUp: EventListener = () => {
      if (activePointerId === null && mouseDownOnBackdrop) {
        clearAll();
      }
    };
    win.addEventListener("blur", handleBlur);
    win.addEventListener("pointerup", handleWinPointerUpOrCancel);
    win.addEventListener("pointercancel", handleWinPointerUpOrCancel);
    win.addEventListener("mouseup", handleWinMouseUp);
    cleanupWindow = () => {
      win.removeEventListener("blur", handleBlur);
      win.removeEventListener("pointerup", handleWinPointerUpOrCancel);
      win.removeEventListener("pointercancel", handleWinPointerUpOrCancel);
      win.removeEventListener("mouseup", handleWinMouseUp);
    };
  };

  return {
    pointerDown({ pointerId, button, isBackdropTarget }) {
      if (options.isBusy() || !isPrimaryPointerEvent({ button }) || !isBackdropTarget) {
        pointerGuard.reset();
        clearAll();
        return;
      }
      if (activePointerId !== null) return;
      activePointerId = pointerId;
      ensureWindowListeners();
      pointerGuard.pointerDown({ pointerId, button, isBackdropTarget });
    },

    pointerUp({ pointerId, button, isBackdropTarget }) {
      if (activePointerId === null || activePointerId !== pointerId) {
        return false;
      }
      activePointerId = null;
      clearWindowListeners();
      // 後続 mouseup での二重閉鎖を防ぐため、同一 pointerId 解放時に mouse 側フラグも必ず落とす
      invalidateMouse();
      if (options.isBusy()) {
        pointerGuard.reset();
        return false;
      }
      return pointerGuard.pointerUp({ pointerId, button, isBackdropTarget });
    },

    pointerCancel(pointerId) {
      if (activePointerId === pointerId) {
        activePointerId = null;
        clearWindowListeners();
        invalidateMouse();
      }
      pointerGuard.pointerCancel(pointerId);
    },

    mouseDown({ button, isBackdropTarget }) {
      const armed = !options.isBusy() && isPrimaryPointerEvent({ button }) && isBackdropTarget;
      mouseDownOnBackdrop = armed;
      if (armed) {
        ensureWindowListeners();
      }
      pointerGuard.mouseDown({ button, isBackdropTarget });
    },

    mouseUp({ button, isBackdropTarget }) {
      const started = mouseDownOnBackdrop;
      mouseDownOnBackdrop = false;
      // pointerdown 開始後は一致する pointerup のみを信頼し、別 pointerId 後の後続 mouseup では閉じない
      if (activePointerId !== null) {
        return false;
      }
      clearWindowListeners();
      if (started && isPrimaryPointerEvent({ button }) && isBackdropTarget && !options.isBusy()) {
        options.onClose();
        return true;
      }
      return false;
    },

    reset() {
      pointerGuard.reset();
      clearAll();
    },
  };
}
