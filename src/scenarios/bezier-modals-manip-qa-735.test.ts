import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
  createLifoSubEditorStack,
  isTextEntryFocusTarget,
} from "../app/modalFocusGuards";
import {
  createBackdropCloseGuardController,
  isImeComposingStudioKey,
} from "../app/studioCanvasPointerGuards";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
} from "../app/useStudioShortcuts";
import { CelTimesheetStudioModal } from "../features/cel_timesheet/CelTimesheetStudioModal";
import {
  BezierCurveEditor,
  computeNextBezierHandleFromKey,
  createBezierHandleDragController,
} from "../features/presets/BezierCurveEditor";
import {
  areCubicBezierCurvesEqual,
  BEZIER_EASE_IN_OUT,
  BEZIER_OVERSHOOT_POP,
  type CubicBezierCurve,
  createBezierSvgLayout,
} from "../features/presets/bezierMath";
import { XdtsTimesheetStudioModal } from "../features/timesheet/XdtsTimesheetStudioModal";
import { ExportModal } from "../features/topbar/ExportModal";
import { OpenProjectModal } from "../features/topbar/OpenProjectModal";
import { ProjectSettingsModal } from "../features/topbar/ProjectSettingsModal";
import { SaveProjectModal } from "../features/topbar/SaveProjectModal";
import { MotionTrackingPanel } from "../features/tracking/MotionTrackingPanel";
import {
  createDefaultFollowAttachment,
  createDefaultStabilizationConfig,
  createStabilizationCommitTracker,
  isSameFollowAttachment,
  isSameManualOverrideList,
  isSameStabilizationConfig,
  isSameTrackingRegion,
  normalizeManualOverride,
} from "../features/tracking/motionTrackingMath";

type FakeListener = (event: Event) => void;

class FakeWindowTarget {
  private listeners = new Map<string, Set<{ fn: FakeListener; capture: boolean }>>();

  addEventListener(
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add({ fn: listener as FakeListener, capture });
  }

  removeEventListener(
    type: string,
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const set = this.listeners.get(type);
    if (!set) return;
    for (const entry of set) {
      if (entry.fn === listener && entry.capture === capture) {
        set.delete(entry);
        break;
      }
    }
  }

  dispatch(type: string, event: Partial<Event & PointerEvent & KeyboardEvent> = {}) {
    const set = this.listeners.get(type);
    if (!set) return;
    const payload = {
      type,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
      ...event,
    } as Event;
    for (const entry of [...set]) {
      entry.fn(payload);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeFakeCaptureTarget(opts?: { throwOnSet?: boolean; initiallyCaptured?: boolean }) {
  const captured = new Set<number>();
  if (opts?.initiallyCaptured) captured.add(1);
  return {
    setPointerCapture: vi.fn((pointerId: number) => {
      if (opts?.throwOnSet) throw new Error("NotFoundError: Invalid pointer id");
      captured.add(pointerId);
    }),
    hasPointerCapture: vi.fn((pointerId: number) => captured.has(pointerId)),
    releasePointerCapture: vi.fn((pointerId: number) => {
      captured.delete(pointerId);
    }),
    isCaptured: (pointerId: number) => captured.has(pointerId),
  };
}

function makeMinimalStudioForRender() {
  return {
    workspace: "timeline",
    activeStudioMode: "timeline",
    clientMode: "browser",
    project: {
      id: "proj-735",
      name: "検証プロジェクト",
      canvas: { width: 1920, height: 1080, fps: 30 },
      layers: [],
      crop: null,
      productionContext: null,
    },
    timeline: {
      projectId: "proj-735",
      width: 1920,
      height: 1080,
      fps: 30,
      totalDurationMs: 10000,
      activeMixPreset: "full_mix",
      tracks: [],
    },
    exportModalOpen: true,
    setExportModalOpen: vi.fn(),
    setMonitorAspectId: vi.fn(),
    refreshProjectHub: vi.fn(),
    exportPhotoImage: vi.fn(async () => true),
    exportTimelineVideo: vi.fn(async () => ({ outputPath: "out.mp4" })),
    saveProjectToDefaultFolder: vi.fn(async () => {}),
    saveProjectAsOneOff: vi.fn(async () => {}),
    saveProjectAs: vi.fn(async () => {}),
    createNewProject: vi.fn(async () => {}),
    openProject: vi.fn(async () => {}),
    projectHub: {
      defaultProjectsDir: "/Projects",
      defaultProjectsDirIsCustom: false,
      registeredFolders: [],
      recentProjects: [],
      lastOpenedProjectPath: null,
      dialogDirs: {
        projectOpen: null,
        projectSave: null,
        mediaImport: null,
        exportOutput: null,
      },
      projects: [],
      series: [],
    },
    lastError: null,
    lastExportSummary: null,
  } as unknown as Parameters<typeof ExportModal>[0]["studio"];
}

afterEach(() => {
  while (hasActiveModalEscapeHandler()) {
    invokeTopModalEscapeHandler();
  }
});

describe("Issue #735: ベジェ曲線・タイムシート・追従補正・主要モーダルの操作安全性シナリオ", () => {
  it("シナリオ 1: BezierCurveEditor のドラッグ制御器が主ボタン・pointerId・捕捉例外フォールバック・単一確定・丸め整合・LIFO Escape・IME 保護を満たす", () => {
    const win = new FakeWindowTarget();
    const target = makeFakeCaptureTarget({ throwOnSet: true });
    const modalEscapeStack: Array<() => void> = [];
    const registerEscape = (fn: () => void) => {
      modalEscapeStack.push(fn);
      return () => {
        const idx = modalEscapeStack.lastIndexOf(fn);
        if (idx >= 0) modalEscapeStack.splice(idx, 1);
      };
    };
    const fireTopEscape = () => {
      modalEscapeStack[modalEscapeStack.length - 1]?.();
    };

    const modalClosed = vi.fn();
    const unregisterModal = registerEscape(modalClosed);

    const onDraft = vi.fn();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const controller = createBezierHandleDragController({
      windowTarget: win,
      registerModalEscape: registerEscape,
      onDraftChange: onDraft,
      onCommit,
      onCancel,
    });

    const threeDecimalOrigin: CubicBezierCurve = { x1: 0.425, y1: 0.125, x2: 0.585, y2: 0.995 };
    const layout = createBezierSvgLayout(threeDecimalOrigin, 240, 176);

    // 右クリック・中クリックは無視
    expect(
      controller.begin({
        pointerId: 1,
        button: 2,
        handle: "p1",
        originCurve: threeDecimalOrigin,
        layout,
        target,
      }),
    ).toBe(false);
    expect(
      controller.begin({
        pointerId: 1,
        button: 1,
        handle: "p1",
        originCurve: threeDecimalOrigin,
        layout,
        target,
      }),
    ).toBe(false);
    expect(controller.isActive()).toBe(false);

    // setPointerCapture が例外を投げてもドラッグ開始でき、小数3桁値の無移動クリック・同座標更新は 0 コミットで P2 も丸め壊さない
    expect(
      controller.begin({
        pointerId: 1,
        button: 0,
        handle: "p1",
        originCurve: threeDecimalOrigin,
        layout,
        target,
      }),
    ).toBe(true);
    expect(controller.updateHandle(1, 0.425, 0.125)).toBe(true);
    expect(controller.commit(1)).toBe(false);
    expect(onCommit).toHaveBeenCalledTimes(0);
    expect(onCancel).toHaveBeenCalledTimes(0);
    expect(win.listenerCount("pointermove")).toBe(0);

    // P1 を実ドラッグしても未操作の P2 小数3桁値 (0.585, 0.995) が一切変質しない
    controller.begin({
      pointerId: 2,
      button: 0,
      handle: "p1",
      originCurve: threeDecimalOrigin,
      layout,
      target,
    });
    controller.updateHandle(2, 0.25, 0.5);
    expect(controller.commit(2)).toBe(true);
    expect(onCommit).toHaveBeenLastCalledWith({ x1: 0.25, y1: 0.5, x2: 0.585, y2: 0.995 });
    onCommit.mockClear();

    // 連続ドラッグ＋別 pointerId 無視＋同一ティック最新値での 1 回確定
    expect(
      controller.begin({
        pointerId: 10,
        button: 0,
        handle: "p1",
        originCurve: BEZIER_EASE_IN_OUT,
        layout: createBezierSvgLayout(BEZIER_EASE_IN_OUT, 240, 176),
        target,
      }),
    ).toBe(true);
    // 2 本目の pointerdown は進行中セッションを上書きしない
    expect(
      controller.begin({
        pointerId: 20,
        button: 0,
        handle: "p2",
        originCurve: BEZIER_OVERSHOOT_POP,
        layout,
        target,
      }),
    ).toBe(false);
    // 別 pointerId の update / commit / cancel はすべて無視
    expect(controller.updateHandle(20, 0.9, 0.9)).toBe(false);
    expect(controller.commit(20)).toBe(false);
    expect(controller.cancel(20)).toBe(false);

    controller.updateHandle(10, 0.25, 0.8);
    controller.updateHandle(10, 0.12, 1.35);
    // ドラッグ中は onCommit が 0 回、仮表示のみ更新
    expect(onCommit).toHaveBeenCalledTimes(0);
    expect(onDraft).toHaveBeenLastCalledWith({ x1: 0.12, y1: 1.35, x2: 0.58, y2: 1.0 }, "p1");

    // window 側の pointerup で最終値 1 回だけ確定
    win.dispatch("pointerup", { pointerId: 10 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({ x1: 0.12, y1: 1.35, x2: 0.58, y2: 1.0 });
    expect(onDraft).toHaveBeenLastCalledWith(null, null);

    // 元位置戻し解放は 0 コミット
    onCommit.mockClear();
    controller.begin({
      pointerId: 11,
      button: 0,
      handle: "p2",
      originCurve: BEZIER_EASE_IN_OUT,
      layout: createBezierSvgLayout(BEZIER_EASE_IN_OUT, 240, 176),
      target,
    });
    controller.updateHandle(11, 0.8, 0.3);
    controller.updateHandle(11, 0.58, 1.0);
    expect(controller.commit(11)).toBe(false);
    expect(onCommit).toHaveBeenCalledTimes(0);

    // ドラッグ中の Escape はモーダルを閉じず、ドラッグ取消のみ実行（LIFO 先取り）
    onCommit.mockClear();
    onCancel.mockClear();
    controller.begin({
      pointerId: 12,
      button: 0,
      handle: "p1",
      originCurve: BEZIER_EASE_IN_OUT,
      layout: createBezierSvgLayout(BEZIER_EASE_IN_OUT, 240, 176),
      target,
    });
    controller.updateHandle(12, 0.7, 0.2);
    fireTopEscape();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(0);
    expect(modalClosed).toHaveBeenCalledTimes(0);
    expect(controller.isActive()).toBe(false);
    // 非ドラッグ時の Escape はモーダルを閉じる
    fireTopEscape();
    expect(modalClosed).toHaveBeenCalledTimes(1);

    // window blur / pointercancel でも確定 0 回で復旧
    for (const evt of ["blur", "pointercancel"] as const) {
      onCommit.mockClear();
      onCancel.mockClear();
      controller.begin({
        pointerId: 13,
        button: 0,
        handle: "p1",
        originCurve: BEZIER_EASE_IN_OUT,
        layout: createBezierSvgLayout(BEZIER_EASE_IN_OUT, 240, 176),
        target,
      });
      controller.updateHandle(13, 0.9, 0.1);
      win.dispatch(evt, { pointerId: 13 });
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledTimes(0);
      expect(controller.isActive()).toBe(false);
    }

    // 外部 curve 変更時の判定ヘルパー＆キーボード微調整（IME・境界無変更・ドラッグ中抑止）
    expect(
      areCubicBezierCurvesEqual({ x1: 0.425, y1: 0, x2: 0.58, y2: 1 }, threeDecimalOrigin),
    ).toBe(false);
    expect(areCubicBezierCurvesEqual(threeDecimalOrigin, { ...threeDecimalOrigin })).toBe(true);
    expect(
      computeNextBezierHandleFromKey({
        curve: BEZIER_EASE_IN_OUT,
        handle: "p1",
        event: { key: "ArrowRight", isComposing: true },
        disabled: false,
        dragging: false,
      }),
    ).toBeNull();
    expect(
      computeNextBezierHandleFromKey({
        curve: BEZIER_EASE_IN_OUT,
        handle: "p1",
        event: { key: "ArrowRight", isComposing: false, keyCode: 229 },
        disabled: false,
        dragging: false,
      }),
    ).toBeNull();
    expect(
      computeNextBezierHandleFromKey({
        curve: BEZIER_EASE_IN_OUT,
        handle: "p1",
        event: { key: "ArrowRight" },
        disabled: false,
        dragging: true,
      }),
    ).toBeNull();
    // 境界 x1 === 0 での ArrowLeft は無変更 (null) かつ P2 小数3桁値 (0.585) でも誤確定しない
    expect(
      computeNextBezierHandleFromKey({
        curve: { x1: 0, y1: 0, x2: 0.585, y2: 1 },
        handle: "p1",
        event: { key: "ArrowLeft" },
        disabled: false,
        dragging: false,
      }),
    ).toBeNull();
    // 通常の矢印操作は更新値を返す
    expect(
      computeNextBezierHandleFromKey({
        curve: BEZIER_EASE_IN_OUT,
        handle: "p1",
        event: { key: "ArrowRight", shiftKey: true },
        disabled: false,
        dragging: false,
      }),
    ).toEqual({ x1: 0.52, y1: 0, x2: 0.58, y2: 1 });

    // SSR 互換確認
    const html = renderToStaticMarkup(
      createElement(BezierCurveEditor, {
        curve: BEZIER_OVERSHOOT_POP,
        onChange: () => {},
      }),
    );
    expect(html).toContain('data-testid="bezier-curve-editor"');

    unregisterModal();
    controller.dispose();
  });

  it("シナリオ 2〜3・5〜7: LIFO Escape の編集要素種別判定・複数サブ編集欄の真の LIFO 順序・IME 保護", () => {
    // テキスト入力系のみ Escape で先にフォーカス解除し、checkbox/range/button/select は除外
    expect(isTextEntryFocusTarget({ tagName: "INPUT", type: "text" } as unknown as Element)).toBe(
      true,
    );
    expect(isTextEntryFocusTarget({ tagName: "INPUT", type: "search" } as unknown as Element)).toBe(
      true,
    );
    expect(isTextEntryFocusTarget({ tagName: "INPUT", type: "number" } as unknown as Element)).toBe(
      true,
    );
    expect(isTextEntryFocusTarget({ tagName: "TEXTAREA" } as unknown as Element)).toBe(true);
    expect(
      isTextEntryFocusTarget({ tagName: "DIV", isContentEditable: true } as unknown as Element),
    ).toBe(true);
    expect(
      isTextEntryFocusTarget({ tagName: "INPUT", type: "checkbox" } as unknown as Element),
    ).toBe(false);
    expect(isTextEntryFocusTarget({ tagName: "INPUT", type: "range" } as unknown as Element)).toBe(
      false,
    );
    expect(isTextEntryFocusTarget({ tagName: "INPUT", type: "radio" } as unknown as Element)).toBe(
      false,
    );
    expect(isTextEntryFocusTarget({ tagName: "BUTTON" } as unknown as Element)).toBe(false);
    expect(isTextEntryFocusTarget({ tagName: "SELECT" } as unknown as Element)).toBe(false);

    // モーダル内のテキスト入力がフォーカス中の 1 回目 Escape は blur して true を返し、2 回目は false
    const blur = vi.fn();
    const fakeInput = { tagName: "INPUT", type: "text", blur };
    const fakeModal = { contains: (node: Node | null) => node === (fakeInput as unknown as Node) };
    expect(blurFocusedTextEntryInModal(fakeModal, { activeElement: fakeInput })).toBe(true);
    expect(blur).toHaveBeenCalledTimes(1);
    expect(blurFocusedTextEntryInModal(fakeModal, { activeElement: { tagName: "BUTTON" } })).toBe(
      false,
    );
    expect(
      blurFocusedTextEntryInModal(fakeModal, {
        activeElement: { tagName: "INPUT", type: "checkbox", blur },
      }),
    ).toBe(false);
    expect(
      blurFocusedTextEntryInModal({ contains: () => false }, { activeElement: fakeInput }),
    ).toBe(false);

    // 複数サブ編集欄の真の LIFO 閉じ順（逆順: 先に tagEditor → 後に addSeries でも後から開いた方を先に閉じる）
    const stack = createLifoSubEditorStack<
      "defaultDir" | "addFolder" | "addSeries" | "tagEditor"
    >();
    stack.syncOpen("tagEditor", true);
    stack.syncOpen("addSeries", true);
    expect(stack.peek()).toBe("addSeries");
    expect(stack.popLatest()).toBe("addSeries");
    stack.syncOpen("addSeries", false);
    expect(stack.popLatest()).toBe("tagEditor");
    stack.syncOpen("tagEditor", false);
    expect(stack.popLatest()).toBeNull();

    // IME 変換中判定（WebKit/Tauri keyCode === 229 を含む）
    expect(isImeComposingStudioKey({ key: "Enter", isComposing: true })).toBe(true);
    expect(isImeComposingStudioKey({ key: "z", isComposing: false, keyCode: 229 })).toBe(true);
    expect(isImeComposingStudioKey({ key: "Enter", nativeEvent: { keyCode: 229 } })).toBe(true);
    expect(isImeComposingStudioKey({ key: "Escape", isComposing: false, keyCode: 27 })).toBe(false);

    // 背景誤閉じ防止（Cel / XDTS / Export / Open / Save 共通コントローラー）
    const win = new FakeWindowTarget();
    let busy = false;
    const onClose = vi.fn();
    const guard = createBackdropCloseGuardController({
      windowTarget: win,
      onClose: () => {
        if (!busy) onClose();
      },
    });
    // 右クリック・内側押下→外側解放・blur 後解放・別 pointerId は閉じない
    guard.pointerDown({ pointerId: 1, button: 2, isBackdropTarget: true });
    expect(guard.pointerUp({ pointerId: 1, button: 2, isBackdropTarget: true })).toBe(false);
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: false });
    expect(guard.pointerUp({ pointerId: 1, button: 0, isBackdropTarget: true })).toBe(false);
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: true });
    win.dispatch("blur");
    expect(guard.pointerUp({ pointerId: 1, button: 0, isBackdropTarget: true })).toBe(false);
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: true });
    expect(guard.pointerUp({ pointerId: 2, button: 0, isBackdropTarget: true })).toBe(false);
    guard.pointerCancel(1);
    // 押下後に busy へ遷移した場合も閉じない
    guard.pointerDown({ pointerId: 3, button: 0, isBackdropTarget: true });
    busy = true;
    guard.pointerUp({ pointerId: 3, button: 0, isBackdropTarget: true });
    expect(onClose).toHaveBeenCalledTimes(0);
    // 非 busy 時の正当クリックのみ 1 回閉じる
    busy = false;
    guard.pointerDown({ pointerId: 4, button: 0, isBackdropTarget: true });
    expect(guard.pointerUp({ pointerId: 4, button: 0, isBackdropTarget: true })).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 4: MotionTrackingPanel の同値抑止と手ブレ補正 onCommit 確定分離（65→80→commit(80)）", () => {
    const region = { x: 10, y: 20, width: 40, height: 30 };
    expect(isSameTrackingRegion(region, { ...region })).toBe(true);
    expect(isSameTrackingRegion(region, { ...region, x: 11 })).toBe(false);

    const att = createDefaultFollowAttachment("mosaic_blur");
    expect(isSameFollowAttachment(att, { ...att })).toBe(true);
    expect(isSameFollowAttachment(att, { ...att, offsetX: att.offsetX + 1 })).toBe(false);
    expect(isSameFollowAttachment(att, { ...att, blurRadiusPx: att.blurRadiusPx + 2 })).toBe(false);

    const ov1 = normalizeManualOverride({
      id: "ov_1",
      startMs: 500,
      endMs: 1500,
      offsetX: 10,
      offsetY: -5,
      mode: "relative_offset",
      keyframes: [],
      featherMs: 0,
      enabled: true,
      label: "補正1",
    });
    expect(isSameManualOverrideList([ov1], [{ ...ov1 }])).toBe(true);
    expect(isSameManualOverrideList([ov1], [{ ...ov1, enabled: false }])).toBe(false);
    expect(isSameManualOverrideList([], [])).toBe(true);

    // 重要: PrecisionSlider が 65 → onChange(80) → onCommit(80) と呼ぶときに commit を握り潰さない
    const base = createDefaultStabilizationConfig();
    const tracker = createStabilizationCommitTracker(base);
    const live80 = { ...base, strength: 80 };
    expect(isSameStabilizationConfig(base, live80)).toBe(false);
    expect(tracker.shouldEmitCommit(live80)).toBe(true);
    tracker.markCommitted(live80);
    // 同じ 80 での再解放は 0 回に抑止
    expect(tracker.shouldEmitCommit({ ...live80 })).toBe(false);
    // 外部（クリップ切替など）から別設定へ差し替わった場合は同期される
    const otherClipConfig = { ...base, strength: 42 };
    tracker.syncExternalConfig(otherClipConfig, live80);
    expect(tracker.shouldEmitCommit({ ...otherClipConfig })).toBe(false);
    expect(tracker.shouldEmitCommit({ ...otherClipConfig, strength: 55 })).toBe(true);

    // 回帰: 65 → commit(80) → Undo(65) → Redo(80) → 再編集(65) で commit が握り潰されない
    const undoRedoTracker = createStabilizationCommitTracker(base);
    undoRedoTracker.markCommitted(live80);
    // 外部 Undo 65 (確定済みなので pendingLive は null)
    undoRedoTracker.syncExternalConfig(base, null);
    // 外部 Redo 80 (pendingLive が null なので 80 へ正常追従)
    undoRedoTracker.syncExternalConfig(live80, null);
    expect(undoRedoTracker.shouldEmitCommit(base)).toBe(true);
  });

  it("シナリオ 8: ProjectSettingsModal の pointer + mouse 複合背景ガードが誤閉じ・二重閉じを完全に防ぐ", () => {
    const win = new FakeWindowTarget();
    let busy = false;
    const onClose = vi.fn();
    const guard = createDualBackdropCloseGuard({
      windowTarget: win,
      isBusy: () => busy,
      onClose,
    });

    // 負例 1: pointerdown(1) → mousedown → blur → mouseup ⇒ 0 回
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseDown({ button: 0, isBackdropTarget: true });
    win.dispatch("blur");
    guard.mouseUp({ button: 0, isBackdropTarget: true });
    expect(onClose).toHaveBeenCalledTimes(0);

    // 負例 2: pointerdown(1) → mousedown → pointercancel(1) → mouseup ⇒ 0 回
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseDown({ button: 0, isBackdropTarget: true });
    guard.pointerCancel(1);
    guard.mouseUp({ button: 0, isBackdropTarget: true });
    expect(onClose).toHaveBeenCalledTimes(0);

    // 負例 3: pointerdown(1) → mousedown → pointerup(2) → mouseup ⇒ 0 回
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseDown({ button: 0, isBackdropTarget: true });
    guard.pointerUp({ pointerId: 2, button: 0, isBackdropTarget: true });
    guard.mouseUp({ button: 0, isBackdropTarget: true });
    expect(onClose).toHaveBeenCalledTimes(0);

    // 負例 4: 押下後に busy=true へ遷移 → pointerup(1) → mouseup ⇒ 0 回
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseDown({ button: 0, isBackdropTarget: true });
    busy = true;
    guard.pointerUp({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseUp({ button: 0, isBackdropTarget: true });
    expect(onClose).toHaveBeenCalledTimes(0);
    busy = false;

    // 負例 5: 背景外リリース（要素 onPointerUp なし・window pointerup(1) のみ）後にロックせず、次の正当クリック(1)と別ポインター(2)が両方動作する
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseDown({ button: 0, isBackdropTarget: true });
    win.dispatch("pointerup", { pointerId: 1 });
    expect(onClose).toHaveBeenCalledTimes(0);
    expect(win.listenerCount("blur")).toBe(0);
    expect(win.listenerCount("pointerup")).toBe(0);
    expect(win.listenerCount("mouseup")).toBe(0);
    // 次の正当クリック(1)が確実に 1 回閉じる
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseDown({ button: 0, isBackdropTarget: true });
    guard.pointerUp({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseUp({ button: 0, isBackdropTarget: true });
    expect(onClose).toHaveBeenCalledTimes(1);
    onClose.mockClear();
    // 背景外 pointercancel(2) 後もリスナー残留なく次タッチ(2)が閉じる
    guard.pointerDown({ pointerId: 2, button: 0, isBackdropTarget: true });
    win.dispatch("pointercancel", { pointerId: 2 });
    expect(win.listenerCount("blur")).toBe(0);
    guard.pointerDown({ pointerId: 2, button: 0, isBackdropTarget: true });
    guard.pointerUp({ pointerId: 2, button: 0, isBackdropTarget: true });
    expect(onClose).toHaveBeenCalledTimes(1);
    onClose.mockClear();

    // 正例 1: pointerdown(1) → mousedown → pointerup(1) → mouseup ⇒ ちょうど 1 回（二重閉じなし）
    guard.pointerDown({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseDown({ button: 0, isBackdropTarget: true });
    guard.pointerUp({ pointerId: 1, button: 0, isBackdropTarget: true });
    guard.mouseUp({ button: 0, isBackdropTarget: true });
    expect(onClose).toHaveBeenCalledTimes(1);

    // 正例 2: pointerdown なしの従来 mouse のみ操作 ⇒ 1 回
    onClose.mockClear();
    guard.mouseDown({ button: 0, isBackdropTarget: true });
    guard.mouseUp({ button: 0, isBackdropTarget: true });
    expect(onClose).toHaveBeenCalledTimes(1);
    guard.reset();
  });

  it("全 8 コンポーネントが SSR 互換で描画でき、既存テスト契約を崩さない", () => {
    const studio = makeMinimalStudioForRender();
    expect(
      renderToStaticMarkup(
        createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
      ),
    ).toContain('data-testid="cel-timesheet-modal"');
    expect(
      renderToStaticMarkup(
        createElement(XdtsTimesheetStudioModal, { open: true, onClose: () => {} }),
      ),
    ).toContain('data-testid="xdts-modal"');
    expect(renderToStaticMarkup(createElement(MotionTrackingPanel, { disabled: false }))).toContain(
      'data-testid="motion-tracking-panel"',
    );
    expect(renderToStaticMarkup(createElement(ExportModal, { studio }))).toContain(
      'data-testid="export-modal"',
    );
    expect(
      renderToStaticMarkup(
        createElement(OpenProjectModal, { open: true, studio, onClose: () => {} }),
      ),
    ).toContain('data-testid="open-project-modal"');
    expect(
      renderToStaticMarkup(
        createElement(SaveProjectModal, { open: true, studio, onClose: () => {} }),
      ),
    ).toContain('data-testid="save-project-modal"');
    expect(
      renderToStaticMarkup(
        createElement(ProjectSettingsModal, { open: true, studio, onClose: () => {} }),
      ),
    ).toContain('data-testid="project-settings-modal"');
  });
});
