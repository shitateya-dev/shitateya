import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PrecisionSlider } from "../app/PrecisionSlider";
import * as pointerImeGuards from "../app/pointerImeGuards";
import * as precisionSliderController from "../app/precisionSliderController";
import { invokeTopModalEscapeHandler, registerModalEscapeHandler } from "../app/useStudioShortcuts";
import { InspectorSlider } from "../features/inspector/InspectorSlider";
import * as photoColorWheelsPanel from "../features/inspector/PhotoColorWheelsPanel";
import * as photoLevelsHslPanel from "../features/inspector/PhotoLevelsHslPanel";
import * as toneCurveEditor from "../features/inspector/ToneCurveEditor";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";

function makeKeyEvent(overrides: {
  key?: string;
  keyCode?: number;
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
  shiftKey?: boolean;
  altKey?: boolean;
}) {
  return {
    key: overrides.key ?? "Escape",
    keyCode: overrides.keyCode ?? 27,
    isComposing: overrides.isComposing ?? false,
    nativeEvent: overrides.nativeEvent,
    shiftKey: overrides.shiftKey ?? false,
    altKey: overrides.altKey ?? false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as KeyboardEvent;
}

function createMockWindow() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const mockWindow = {
    addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(fn);
    },
    removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
      listeners.get(type)?.delete(fn);
    },
    dispatch: (type: string, ev: unknown) => {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        if (typeof fn === "function") fn(ev as Event);
      }
    },
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
  };
  return mockWindow;
}

describe("Issue #711: 共用スライダー・トーンカーブ・カラーホイール・レベル補正の直接操作安全化", () => {
  it("シナリオ 1: pointerImeGuards のモーダル Escape 先取り・自己解除・IME 素通り・opt-out", () => {
    const mockWin = createMockWindow();
    vi.stubGlobal("window", mockWin);
    const modalClose = vi.fn();
    const unregisterModal = registerModalEscapeHandler(modalClose);

    try {
      const onCancel = vi.fn();
      // Intentionally do NOT call cleanup inside onCancel to verify synchronous self-unregister
      const cleanup = pointerImeGuards.attachActiveDragAbortListeners({ onCancel });

      // IME composing Escape passes through without cancel or modal close
      const imeEsc = makeKeyEvent({ key: "Escape", keyCode: 229 });
      mockWin.dispatch("keydown", imeEsc);
      expect(imeEsc.preventDefault).not.toHaveBeenCalled();
      expect(imeEsc.stopPropagation).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
      expect(modalClose).not.toHaveBeenCalled();

      // 1st Escape via useStudioShortcuts LIFO modal stack cancels drag ONLY, NOT modal
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(modalClose).not.toHaveBeenCalled();

      // Simultaneous window blur or duplicate keydown must not re-fire onCancel
      mockWin.dispatch("blur", {});
      const dupEsc = makeKeyEvent({ key: "Escape", keyCode: 27 });
      mockWin.dispatch("keydown", dupEsc);
      expect(onCancel).toHaveBeenCalledTimes(1);

      // 2nd Escape MUST close the modal even though onCancel did NOT call cleanup()
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(modalClose).toHaveBeenCalledTimes(1);

      cleanup();
      expect(mockWin.listenerCount("keydown")).toBe(0);
      expect(mockWin.listenerCount("blur")).toBe(0);

      // Throwing onCancel still unregisters cleanly so 2nd Escape closes modal
      const modalClose2 = vi.fn();
      const unregisterModal2 = registerModalEscapeHandler(modalClose2);
      try {
        const throwingCancel = vi.fn(() => {
          throw new Error("cancel failure");
        });
        const cleanup2 = pointerImeGuards.attachActiveDragAbortListeners({
          onCancel: throwingCancel,
        });
        expect(() => invokeTopModalEscapeHandler()).toThrow("cancel failure");
        expect(throwingCancel).toHaveBeenCalledTimes(1);
        expect(modalClose2).not.toHaveBeenCalled();
        expect(invokeTopModalEscapeHandler()).toBe(true);
        expect(modalClose2).toHaveBeenCalledTimes(1);
        cleanup2();
      } finally {
        unregisterModal2();
      }

      // preemptModalEscape: false must NOT register on LIFO modal stack
      const modalClose3 = vi.fn();
      const unregisterModal3 = registerModalEscapeHandler(modalClose3);
      try {
        const nonPreemptCancel = vi.fn();
        const cleanup3 = pointerImeGuards.attachActiveDragAbortListeners({
          onCancel: nonPreemptCancel,
          preemptModalEscape: false,
        });
        expect(invokeTopModalEscapeHandler()).toBe(true);
        expect(modalClose3).toHaveBeenCalledTimes(1);
        expect(nonPreemptCancel).not.toHaveBeenCalled();
        cleanup3();
      } finally {
        unregisterModal3();
      }
    } finally {
      unregisterModal();
      vi.unstubAllGlobals();
    }
  });

  it("シナリオ 1b: 全角数字・符号の正規化とステップ安全クランプ", () => {
    expect(pointerImeGuards.normalizeNumericDraftText("　＋１２．５　")).toBe("+12.5");
    expect(pointerImeGuards.normalizeNumericDraftText("－０．２５")).toBe("-0.25");
    expect(pointerImeGuards.normalizeNumericDraftText("ー３")).toBe("-3");
    expect(pointerImeGuards.parseClampedStepNumber("１２", 0, 255, 1, 0)).toBe(12);
    expect(pointerImeGuards.parseClampedStepNumber("", 0, 255, 1, 0)).toBeNull();
    expect(pointerImeGuards.parseClampedStepNumber("abc", 0, 255, 1, 0)).toBeNull();
    expect(pointerImeGuards.parseClampedStepNumber("1.5", -1, 1, 0, 2)).toBe(1);
    expect(pointerImeGuards.parseClampedStepNumber("5", 10, 5, 1, 0)).toBe(10);
  });

  it("シナリオ 2 & 3: 共用スライダーコントローラ（スクラブ・レンジ・数値編集・IME・モーダルEsc先取り・無変更0件）", () => {
    const mockWin = createMockWindow();
    vi.stubGlobal("window", mockWin);
    const modalClose = vi.fn();
    const unregisterModal = registerModalEscapeHandler(modalClose);

    try {
      const onChange = vi.fn();
      const onCommit = vi.fn();
      const onReleaseRange = vi.fn();
      const ctrl = precisionSliderController.createSliderInteractionController({
        min: -3,
        max: 3,
        step: 0.1,
        precision: 1,
        onChange,
        onCommit,
        onReleaseRange,
      });

      // Step <= 0 never returns NaN
      expect(Number.isNaN(precisionSliderController.clampSliderValue(1, 0, 10, 0, 2))).toBe(false);
      expect(precisionSliderController.clampSliderValue(5, 10, 2, 1, 0)).toBe(10);

      // 1. Scrub: ignore non-primary button / other pointerId, deduplicate, commit fresh value
      expect(ctrl.startScrub(1, 100, 0, 2)).toBe(false); // right click
      expect(ctrl.startScrub(10, 100, 0, 0)).toBe(true);
      // Other pointerId ignored
      expect(ctrl.moveScrub(99, 200, false, false)).toBe(false);
      expect(ctrl.endScrub(99)).toBe(false);
      expect(ctrl.cancelScrub(99)).toBe(false);
      // Normal move (no React re-render) + fresh commit on pointerup
      expect(ctrl.moveScrub(10, 180, false, false)).toBe(true);
      expect(onChange).toHaveBeenLastCalledWith(3);
      const countAfterMove = onChange.mock.calls.length;
      // Same position move is deduplicated
      expect(ctrl.moveScrub(10, 180, false, false)).toBe(false);
      expect(onChange).toHaveBeenCalledTimes(countAfterMove);
      // Pointerup commits fresh value 3 (not stale 0) exactly once
      expect(ctrl.endScrub(10)).toBe(true);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith(3);
      // Re-entrant lostpointercapture after endScrub is safe no-op
      expect(ctrl.cancelScrub(10)).toBe(false);
      expect(onCommit).toHaveBeenCalledTimes(1);

      // 2. Scrub: return-to-origin produces 0 commits
      onChange.mockClear();
      onCommit.mockClear();
      ctrl.startScrub(11, 100, 1, 0);
      ctrl.moveScrub(11, 140, false, false);
      expect(onChange).toHaveBeenCalledWith(2.5);
      ctrl.moveScrub(11, 100, false, false);
      expect(onChange).toHaveBeenLastCalledWith(1);
      ctrl.endScrub(11);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // 3. Scrub: Escape preempts modal and restores startVal once with 0 commits
      onChange.mockClear();
      onCommit.mockClear();
      ctrl.startScrub(12, 100, 0.5, 0);
      ctrl.moveScrub(12, 140, true, false); // Shift 2.5x
      expect(onChange).toHaveBeenCalledWith(3);
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(modalClose).not.toHaveBeenCalled();
      expect(onChange).toHaveBeenLastCalledWith(0.5);
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(onCommit).toHaveBeenCalledTimes(0);
      // Next Escape closes modal
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(modalClose).toHaveBeenCalledTimes(1);
      modalClose.mockClear();

      // 4. Scrub: Alt fine sensitivity & unmoved scrub emits 0 onChange / 0 onCommit
      onChange.mockClear();
      onCommit.mockClear();
      ctrl.startScrub(13, 100, 0, 0);
      ctrl.moveScrub(13, 116, false, true); // dx=16/160=0.1 * span 6 * 0.2 = 0.12 -> clamped step 0.1
      expect(onChange).toHaveBeenLastCalledWith(0.1);
      ctrl.cancelScrub(13);
      expect(onChange).toHaveBeenLastCalledWith(0);
      expect(onCommit).toHaveBeenCalledTimes(0);

      onChange.mockClear();
      onCommit.mockClear();
      ctrl.startScrub(14, 100, 0, 0);
      ctrl.endScrub(14);
      expect(onChange).toHaveBeenCalledTimes(0);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // 5. Range drag: Escape restore, return-to-origin 0 commits, keyboard change-only commit
      onChange.mockClear();
      onCommit.mockClear();
      ctrl.startRange(20, 0);
      ctrl.updateRange(1.5);
      ctrl.updateRange(1.5); // dup ignored
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(modalClose).not.toHaveBeenCalled();
      expect(onChange).toHaveBeenLastCalledWith(0);
      expect(onCommit).toHaveBeenCalledTimes(0);
      // Post-cancel range change from same gesture is ignored until new pointerdown/up
      ctrl.updateRange(2.0);
      expect(onChange).toHaveBeenCalledTimes(2);
      ctrl.endRange(20);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // Normal range drag + fresh commit
      onChange.mockClear();
      onCommit.mockClear();
      ctrl.startRange(21, 0);
      ctrl.updateRange(2.2);
      ctrl.endRange(21);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith(2.2);

      // Return-to-origin range drag -> 0 commits
      onChange.mockClear();
      onCommit.mockClear();
      ctrl.startRange(22, 0.5);
      ctrl.updateRange(1.5);
      ctrl.updateRange(0.5);
      ctrl.endRange(22);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // Blocking #1/#2/#3 regression:
      // - wrong pointerId endRange/cancelRange must NOT fire onReleaseRange
      // - terminal pointercancel / window blur clears session immediately & fires onReleaseRange
      // - subsequent keyboard updateRange works immediately (not wedged by cancelled: true)
      onChange.mockClear();
      onCommit.mockClear();
      onReleaseRange.mockClear();
      ctrl.startRange(25, 0);
      ctrl.updateRange(1.2);
      expect(ctrl.endRange(99)).toBe(false);
      expect(ctrl.cancelRange(99, true)).toBe(false);
      expect(onReleaseRange).toHaveBeenCalledTimes(0);
      expect(ctrl.cancelRange(25, true)).toBe(true);
      expect(onReleaseRange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith(0);
      expect(onCommit).toHaveBeenCalledTimes(0);
      // Keyboard arrow immediately after pointercancel MUST work
      onChange.mockClear();
      expect(ctrl.updateRange(0.3)).toBe(true);
      expect(onChange).toHaveBeenLastCalledWith(0.3);
      ctrl.handleRangeKeyUp("ArrowRight");
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith(0.3);

      // Window blur terminal abort clears range session & calls onReleaseRange
      onChange.mockClear();
      onCommit.mockClear();
      onReleaseRange.mockClear();
      ctrl.startRange(26, 0);
      ctrl.updateRange(1.4);
      mockWin.dispatch("blur", {});
      expect(onReleaseRange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith(0);
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(ctrl.updateRange(0.4)).toBe(true);
      ctrl.handleRangeKeyUp("ArrowRight");
      expect(onCommit).toHaveBeenCalledWith(0.4);

      // Escape non-terminal abort swallows trailing change, then clearCancelledRange unblocks keys
      onChange.mockClear();
      onCommit.mockClear();
      onReleaseRange.mockClear();
      ctrl.startRange(27, 0);
      ctrl.updateRange(1.1);
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(onChange).toHaveBeenLastCalledWith(0);
      expect(ctrl.updateRange(2.2)).toBe(false);
      expect(ctrl.clearCancelledRange()).toBe(true);
      expect(onReleaseRange).toHaveBeenCalledTimes(1);
      expect(ctrl.updateRange(0.5)).toBe(true);
      ctrl.handleRangeKeyUp("ArrowRight");
      expect(onCommit).toHaveBeenCalledWith(0.5);

      // Unrelated keyUp (Tab/Shift/Alt/Escape) produces 0 commits
      onChange.mockClear();
      onCommit.mockClear();
      ctrl.handleRangeKeyUp("Tab");
      ctrl.handleRangeKeyUp("Shift");
      ctrl.handleRangeKeyUp("Escape");
      expect(onCommit).toHaveBeenCalledTimes(0);
      // Keyboard value change commits once on keyUp
      ctrl.updateRange(0.6);
      ctrl.handleRangeKeyUp("ArrowRight");
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith(0.6);
      ctrl.handleRangeKeyUp("ArrowRight"); // already flushed
      expect(onCommit).toHaveBeenCalledTimes(1);

      // 6. Numeric edit: Enter+blur commits once, Escape+blur 0 commits, unchanged 0 commits, full-width works
      onChange.mockClear();
      onCommit.mockClear();
      ctrl.beginEdit(1.0);
      expect(ctrl.commitEdit("＋２．０")).toBe(true);
      expect(ctrl.commitEdit("＋２．０")).toBe(false); // simulated immediate blur
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(2);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith(2);

      onChange.mockClear();
      onCommit.mockClear();
      ctrl.beginEdit(1.0);
      expect(ctrl.cancelEdit()).toBe(true);
      expect(ctrl.commitEdit("2.5")).toBe(false); // simulated blur after Escape
      expect(onChange).toHaveBeenCalledTimes(0);
      expect(onCommit).toHaveBeenCalledTimes(0);

      onChange.mockClear();
      onCommit.mockClear();
      ctrl.beginEdit(1.0);
      expect(ctrl.commitEdit("1.0")).toBe(false); // unchanged
      expect(onChange).toHaveBeenCalledTimes(0);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // 7. Reset: no-op when already at default
      onChange.mockClear();
      onCommit.mockClear();
      expect(ctrl.reset(0, 0)).toBe(false);
      expect(onChange).toHaveBeenCalledTimes(0);
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(ctrl.reset(1.5, 0)).toBe(true);
      expect(onChange).toHaveBeenCalledWith(0);
      expect(onCommit).toHaveBeenCalledWith(0);

      // 8. Dispose cleans up active drag cleanly
      onChange.mockClear();
      onCommit.mockClear();
      ctrl.startScrub(30, 100, 0, 0);
      ctrl.moveScrub(30, 160, false, false);
      ctrl.dispose();
      expect(onChange).toHaveBeenLastCalledWith(0);
      expect(onCommit).toHaveBeenCalledTimes(0);
    } finally {
      unregisterModal();
      vi.unstubAllGlobals();
    }
  });

  it("シナリオ 4: トーンカーブ下書きコントローラ（点追加中断破棄・高速連続移動・元位置戻し・同値スナップ）", () => {
    const mockWin = createMockWindow();
    vi.stubGlobal("window", mockWin);
    const modalClose = vi.fn();
    const unregisterModal = registerModalEscapeHandler(modalClose);

    try {
      const onDraft = vi.fn();
      const onCommit = vi.fn();
      const onRelease = vi.fn();
      const ctrl = toneCurveEditor.createToneCurveDragController({
        onDraft,
        onCommit,
        onRelease,
      });

      const basePoints = [
        { x: 0, y: 0 },
        { x: 255, y: 255 },
      ];

      // 1. Add new point on empty space -> drag -> Escape discards point completely, 0 commits
      expect(ctrl.start(1, "rgb", basePoints, { x: 120, y: 120 }, true, 0)).toBe(true);
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(onDraft).toHaveBeenLastCalledWith(
        [
          { x: 0, y: 0 },
          { x: 120, y: 120 },
          { x: 255, y: 255 },
        ],
        1,
      );
      ctrl.move(1, { x: 140, y: 200 });
      ctrl.move(1, { x: 150, y: 210 });
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(modalClose).not.toHaveBeenCalled();
      expect(onDraft).toHaveBeenLastCalledWith(null, null);
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(onRelease).toHaveBeenCalledTimes(1);

      // 2. Rapid multi-move on existing point -> 1 commit with fresh coordinates
      onDraft.mockClear();
      onCommit.mockClear();
      onRelease.mockClear();
      const withMid = [
        { x: 0, y: 0 },
        { x: 100, y: 100 },
        { x: 255, y: 255 },
      ];
      expect(ctrl.start(2, "rgb", withMid, { x: 100, y: 100 }, false, 1)).toBe(true);
      ctrl.move(99, { x: 200, y: 20 }); // wrong pointerId ignored
      ctrl.move(2, { x: 110, y: 130 });
      ctrl.move(2, { x: 120, y: 150 });
      ctrl.move(2, { x: 130, y: 170 });
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(ctrl.end(2)).toBe(true);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith("rgb", [
        { x: 0, y: 0 },
        { x: 130, y: 170 },
        { x: 255, y: 255 },
      ]);
      // Re-entrant lostpointercapture does not rollback or re-commit
      expect(ctrl.cancel(2)).toBe(false);
      expect(onCommit).toHaveBeenCalledTimes(1);

      // 3. Return-to-origin produces 0 commits
      onCommit.mockClear();
      ctrl.start(3, "rgb", withMid, { x: 100, y: 100 }, false, 1);
      ctrl.move(3, { x: 140, y: 180 });
      ctrl.move(3, { x: 100, y: 100 });
      ctrl.end(3);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // 4. Empty-space click add without drag -> 1 commit (point count changed)
      onCommit.mockClear();
      ctrl.start(4, "rgb", basePoints, { x: 100, y: 120 }, true, 0);
      ctrl.end(4);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith("rgb", [
        { x: 0, y: 0 },
        { x: 100, y: 120 },
        { x: 255, y: 255 },
      ]);

      // 5. Snap to existing point (within MIN_POINT_SEPARATION=4, same y) -> 0 commits
      onCommit.mockClear();
      ctrl.start(5, "rgb", withMid, { x: 102, y: 100 }, true, 0);
      ctrl.end(5);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // 6. State equality check & default curve SSR stable key check
      expect(
        toneCurveEditor.areCurveStatesEqual(createDefaultToneCurve(), createDefaultToneCurve()),
      ).toBe(true);
      const html = renderToStaticMarkup(
        createElement(toneCurveEditor.ToneCurveEditor, { curve: createDefaultToneCurve() }),
      );
      expect(html).toContain('data-testid="tone-curve-editor"');
    } finally {
      unregisterModal();
      vi.unstubAllGlobals();
    }
  });

  it("シナリオ 5: カラーホイール下書きコントローラ（パック/輝度・厳密同値・中断0件・モーダルEsc先取り）", () => {
    const mockWin = createMockWindow();
    vi.stubGlobal("window", mockWin);
    const modalClose = vi.fn();
    const unregisterModal = registerModalEscapeHandler(modalClose);

    try {
      const onDraft = vi.fn();
      const onCommit = vi.fn();
      const onRelease = vi.fn();
      const ctrl = photoColorWheelsPanel.createWheelDragController({
        onDraft,
        onCommit,
        onRelease,
      });

      const startVec = { x: 0, y: 0, luma: 0 };

      // 1. Puck drag -> multiple moves -> 1 commit on end
      expect(ctrl.startPuck(1, startVec, 0)).toBe(true);
      ctrl.updatePuck(99, { x: 0.9, y: 0.9 }); // wrong pointerId ignored
      ctrl.updatePuck(1, { x: 0.2, y: 0.3 });
      ctrl.updatePuck(1, { x: 0.4, y: -0.2 });
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(onDraft).toHaveBeenLastCalledWith({ x: 0.4, y: -0.2, luma: 0 });
      expect(ctrl.end(1)).toBe(true);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith({ x: 0.4, y: -0.2, luma: 0 });
      expect(ctrl.cancel(1)).toBe(false); // re-entrant safe

      // 2. Escape preempts modal and discards puck draft (0 commits)
      onDraft.mockClear();
      onCommit.mockClear();
      ctrl.startPuck(2, startVec, 0);
      ctrl.updatePuck(2, { x: 0.5, y: 0.5 });
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(modalClose).not.toHaveBeenCalled();
      expect(onDraft).toHaveBeenLastCalledWith(null);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // 3. Exact equality check (tiny 0.002 < NEUTRAL_EPSILON 0.004 IS a change!)
      expect(
        photoColorWheelsPanel.areWheelVectorsEqual(
          { x: 0, y: 0, luma: 0 },
          { x: 0.002, y: 0, luma: 0 },
        ),
      ).toBe(false);
      onCommit.mockClear();
      ctrl.startPuck(3, startVec, 0);
      ctrl.updatePuck(3, { x: 0.002, y: 0 });
      ctrl.end(3);
      expect(onCommit).toHaveBeenCalledTimes(1);

      // 4. Return-to-origin produces 0 commits
      onCommit.mockClear();
      ctrl.startPuck(4, { x: 0.3, y: 0.1, luma: 0.2 }, 0);
      ctrl.updatePuck(4, { x: 0.7, y: -0.4 });
      ctrl.updatePuck(4, { x: 0.3, y: 0.1 });
      ctrl.end(4);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // 5. Luma drag -> live draft -> Escape 0 commits -> normal commit 1
      onDraft.mockClear();
      onCommit.mockClear();
      ctrl.startLuma(5, startVec);
      ctrl.updateLuma(0.42);
      expect(onDraft).toHaveBeenLastCalledWith({ x: 0, y: 0, luma: 0.42 });
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(onDraft).toHaveBeenLastCalledWith(null);
      expect(onCommit).toHaveBeenCalledTimes(0);

      ctrl.startLuma(6, startVec);
      ctrl.updateLuma(-0.3);
      ctrl.end(6);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith({ x: 0, y: 0, luma: -0.3 });

      // Blocking #1/#2/#3 regression on luma slider:
      onDraft.mockClear();
      onCommit.mockClear();
      onRelease.mockClear();
      ctrl.startLuma(7, startVec);
      ctrl.updateLuma(0.5);
      expect(ctrl.end(99)).toBe(false);
      expect(ctrl.cancel(99, true)).toBe(false);
      expect(onRelease).toHaveBeenCalledTimes(0);
      expect(ctrl.cancel(7, true)).toBe(true);
      expect(onRelease).toHaveBeenCalledTimes(1);
      expect(onRelease).toHaveBeenCalledWith("luma", 7, false);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // Keyboard luma works immediately after terminal cancel AND return-to-origin clears pending
      onDraft.mockClear();
      onCommit.mockClear();
      expect(ctrl.updateLuma(0.2, startVec)).toBe(true);
      expect(ctrl.updateLuma(0, startVec)).toBe(false);
      expect(onDraft).toHaveBeenLastCalledWith(null);
      expect(ctrl.flushKeyboardLuma()).toBe(false);
      expect(onCommit).toHaveBeenCalledTimes(0);
    } finally {
      unregisterModal();
      vi.unstubAllGlobals();
    }
  });

  it("シナリオ 6: レベル補正排他ドラッグコントローラ＆数値入力ドラフト解析", () => {
    const mockWin = createMockWindow();
    vi.stubGlobal("window", mockWin);
    const modalClose = vi.fn();
    const unregisterModal = registerModalEscapeHandler(modalClose);

    try {
      const onDraft = vi.fn();
      const onCommit = vi.fn();
      const onRelease = vi.fn();
      const ctrl = photoLevelsHslPanel.createLevelsDragController({
        onDraft,
        onCommit,
        onRelease,
      });

      const baseSpec = photoLevelsHslPanel.createDefaultLevelsChannel();

      // 1. Exclusive track lock: output track pointerdown ignored while input drag active
      expect(ctrl.start("input", "input-black", "rgb", 1, baseSpec, 24, 0)).toBe(true);
      expect(ctrl.start("output", "output-black", "rgb", 2, baseSpec, 50, 0)).toBe(false);
      // Rapid move from stale closure safe (uses session startSpec)
      expect(ctrl.update("input", 1, 40)).toBe(true);
      expect(ctrl.update("input", 1, 60)).toBe(true);
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(onDraft).toHaveBeenLastCalledWith("rgb", { ...baseSpec, inputBlack: 60 });
      expect(ctrl.end("input", 1)).toBe(true);
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith("rgb", { ...baseSpec, inputBlack: 60 });

      // 2. Escape preempts modal and discards draft
      onDraft.mockClear();
      onCommit.mockClear();
      ctrl.start("input", "gamma", "rgb", 3, baseSpec, 1.0, 0);
      ctrl.update("input", 3, 1.85);
      expect(invokeTopModalEscapeHandler()).toBe(true);
      expect(modalClose).not.toHaveBeenCalled();
      expect(onDraft).toHaveBeenLastCalledWith("rgb", null);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // 3. Return-to-origin produces 0 commits
      onCommit.mockClear();
      ctrl.start("output", "output-white", "rgb", 4, baseSpec, 255, 0);
      ctrl.update("output", 4, 200);
      ctrl.update("output", 4, 255);
      ctrl.end("output", 4);
      expect(onCommit).toHaveBeenCalledTimes(0);

      // 4. Full-width / partial / empty numeric draft parsing
      expect(photoLevelsHslPanel.parseLevelsNumericDraft("inputBlack", "１２", baseSpec)).toBe(12);
      expect(photoLevelsHslPanel.parseLevelsNumericDraft("inputBlack", "", baseSpec)).toBeNull();
      expect(photoLevelsHslPanel.parseLevelsNumericDraft("gamma", "1.", baseSpec)).toBe(1);
      expect(photoLevelsHslPanel.parseLevelsNumericDraft("gamma", "１．５", baseSpec)).toBe(1.5);
      expect(photoLevelsHslPanel.parseLevelsNumericDraft("inputWhite", "３００", baseSpec)).toBe(
        255,
      );

      // 5. Numeric input draft cross-channel protection + SSR renders text inputMode="decimal"
      const html = renderToStaticMarkup(
        createElement(photoLevelsHslPanel.PhotoLevelsHslPanel, {
          levels: photoLevelsHslPanel.createDefaultLevelsState(),
          hsl: photoLevelsHslPanel.createDefaultHslMixerState(),
        }),
      );
      expect(html).toContain('inputMode="decimal"');
      expect(html).not.toContain('type="number"');

      // 6. Existing PrecisionSlider / InspectorSlider SSR smoke checks preserved
      const psHtml = renderToStaticMarkup(
        createElement(PrecisionSlider, {
          label: "露出",
          value: 0.25,
          min: -3,
          max: 3,
          step: 0.05,
          bipolar: true,
          onChange: () => {},
        }),
      );
      expect(psHtml).toContain("+0.25");
      const isHtml = renderToStaticMarkup(
        createElement(InspectorSlider, {
          label: "露出",
          value: 1.5,
          min: -3,
          max: 3,
          step: 0.1,
          disabled: true,
          onChange: () => {},
        }),
      );
      expect(isHtml).not.toContain("opacity-50");
    } finally {
      unregisterModal();
      vi.unstubAllGlobals();
    }
  });
});
