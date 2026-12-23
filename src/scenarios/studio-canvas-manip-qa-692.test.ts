import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachActiveDragWindowGuards,
  createBackdropCloseGuardController,
  createRangeSliderDraftController,
  createStudioDragSessionController,
  isImeComposingStudioKey,
  isPrimaryPointerEvent,
  tryReleasePointerCaptureSafe,
  trySetPointerCaptureSafe,
} from "../app/studioCanvasPointerGuards";
import {
  handleStudioPriorityShortcutKeyDown,
  hasActiveModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  ColorMatchWipePanel,
  createDefaultColorMatchWipeConfig,
} from "../features/color/ColorMatchWipePanel";
import { BoneDeformEvalStudioModal } from "../features/photo/BoneDeformEvalStudioModal";
import {
  adjustCostumeComparisonSlot,
  createDefaultBoneDeformProjectState,
  editSceneIndependently,
} from "../features/photo/boneDeformEvalEngine";
import {
  boneDeformEvalActions,
  getBoneDeformEvalState,
  PHOTO_BONE_DEFORM_EVAL_STORAGE_KEY,
  resolveProjectBoneDeformEval,
  subscribeBoneDeformEvalState,
} from "../features/photo/boneDeformEvalStore";
import { LiquifyPanel } from "../features/photo/LiquifyPanel";
import { createDefaultLiquifyConfig } from "../features/photo/liquifyWarpEngine";
import { CutReviewComparePanel } from "../features/storyboard/CutReviewComparePanel";
import { createDefaultSharedReferenceMaster } from "../features/storyboard/cutReviewEngine";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";
import {
  clipSpeedRampActions,
  subscribeClipSpeedRampStore,
} from "../features/timeline/clipSpeedRampStore";
import { DepthCameraStudioModal } from "../features/timeline/DepthCameraStudioModal";
import {
  depthCameraStoreActions,
  getDepthCameraState,
  subscribeDepthCamera,
} from "../features/timeline/depthCameraStore";
import { SpeedRampPanel } from "../features/timeline/SpeedRampPanel";
import {
  applySpeedRampPreset,
  createDefaultSpeedRampConfig,
} from "../features/timeline/speedRampCurve";
import { TrackMatteStudioModal } from "../features/timeline/TrackMatteStudioModal";
import {
  getTrackMatteState,
  subscribeTrackMatte,
  trackMatteStoreActions,
} from "../features/timeline/trackMatteStore";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function makeFakeWindowTarget() {
  const listeners = new Map<string, Set<{ fn: EventListener; capture: boolean }>>();
  const target = {
    addEventListener(type: string, fn: EventListener, options?: boolean | AddEventListenerOptions) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add({ fn, capture });
    },
    removeEventListener(
      type: string,
      fn: EventListener,
      options?: boolean | AddEventListenerOptions,
    ) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      const set = listeners.get(type);
      if (!set) return;
      for (const entry of set) {
        if (entry.fn === fn && entry.capture === capture) {
          set.delete(entry);
        }
      }
    },
    dispatch(type: string, eventInit: Record<string, unknown> = {}) {
      const set = listeners.get(type);
      if (!set) return { prevented: false, stopped: false, stoppedImmediate: false };
      let prevented = false;
      let stopped = false;
      let stoppedImmediate = false;
      const evt = {
        type,
        ...eventInit,
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          stopped = true;
          stoppedImmediate = true;
        },
      };
      const entries = Array.from(set).sort((a, b) => Number(b.capture) - Number(a.capture));
      for (const entry of entries) {
        entry.fn(evt as unknown as Event);
        if (stoppedImmediate) break;
      }
      return { prevented, stopped, stoppedImmediate };
    },
    count(type: string, capture?: boolean) {
      const set = listeners.get(type);
      if (!set) return 0;
      if (capture === undefined) return set.size;
      let n = 0;
      for (const entry of set) {
        if (entry.capture === capture) n += 1;
      }
      return n;
    },
  };
  return target;
}

function makeFakeMemoryStorage(): Storage & { writes: number } {
  const map = new Map<string, string>();
  return {
    writes: 0,
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      this.writes += 1;
      map.set(key, value);
    },
  };
}

function makeTwoClipTimeline(): TimelineSnapshotDto_Serialize {
  return {
    projectId: "proj-692",
    width: 1280,
    height: 720,
    fps: 30,
    totalDurationMs: 6000,
    tracks: [
      {
        id: "v1",
        name: "映像 1",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volume: 1,
        pan: 0,
        clips: [
          {
            id: "clip_fill",
            assetId: "asset_1",
            name: "風景カット",
            sourcePath: "/tmp/fill.mp4",
            startMs: 0,
            durationMs: 4000,
            sourceInMs: 0,
            opacity: 1,
            scale: 1,
            positionX: 0,
            positionY: 0,
            rotationDeg: 0,
            volume: 1,
            fadeInMs: 0,
            fadeOutMs: 0,
            effects: [],
            keyframes: [],
            transitionIn: null,
            transitionOut: null,
            adjustment: null,
          },
        ],
      },
      {
        id: "v2",
        name: "映像 2",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volume: 1,
        pan: 0,
        clips: [
          {
            id: "clip_matte",
            assetId: "asset_2",
            name: "題字マット",
            sourcePath: "/tmp/matte.mp4",
            startMs: 0,
            durationMs: 4000,
            sourceInMs: 0,
            opacity: 1,
            scale: 1,
            positionX: 0,
            positionY: 0,
            rotationDeg: 0,
            volume: 1,
            fadeInMs: 0,
            fadeOutMs: 0,
            effects: [],
            keyframes: [],
            transitionIn: null,
            transitionOut: null,
            adjustment: null,
          },
        ],
      },
    ],
    markers: [],
    subtitleCues: [],
    duckingRules: [],
    audioMixPreset: "standard",
  } as unknown as TimelineSnapshotDto_Serialize;
}

const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  clipSpeedRampActions.resetAll();
  depthCameraStoreActions.setIpcBridge(null);
  depthCameraStoreActions.reset();
  trackMatteStoreActions.setIpcBridge(null);
  trackMatteStoreActions.reset();
  boneDeformEvalActions.resetAllForTest(true);
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorageDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
  vi.restoreAllMocks();
});

describe("Issue #692: 共通ポインター・IME ガード & ドラッグセッション制御", () => {
  it("IME 変換中判定が isComposing / nativeEvent.isComposing / keyCode 229 をすべて検出する", () => {
    expect(isImeComposingStudioKey({ key: "Enter" })).toBe(false);
    expect(isImeComposingStudioKey({ key: "Enter", isComposing: true })).toBe(true);
    expect(isImeComposingStudioKey({ key: "Escape", nativeEvent: { isComposing: true } })).toBe(
      true,
    );
    expect(isImeComposingStudioKey({ key: "Enter", keyCode: 229 })).toBe(true);
    expect(isImeComposingStudioKey({ key: "ArrowRight", nativeEvent: { keyCode: 229 } })).toBe(
      true,
    );
    expect(isImeComposingStudioKey({ key: "Escape", isComposing: false, keyCode: 27 })).toBe(false);
  });

  it("右クリック・中クリック・別ポインターを拒否し、捕捉失敗耐性・同一 tick 最新確定・再入安全・Esc 取消復元を保証する", () => {
    const win = makeFakeWindowTarget();
    const committed: Array<{ x: number; y: number }> = [];
    const cancelled: Array<{ x: number; y: number }> = [];
    const releasedOrder: string[] = [];

    const captureTarget = {
      captured: new Set<number>(),
      setPointerCapture(id: number) {
        if (id === 7) {
          throw new Error("capture rejected");
        }
        this.captured.add(id);
      },
      hasPointerCapture(id: number) {
        return this.captured.has(id);
      },
      releasePointerCapture(id: number) {
        releasedOrder.push(`release:${id}`);
        // Simulate re-entrant lostpointercapture during release
        session.cancel(id);
        this.captured.delete(id);
      },
    };

    const session = createStudioDragSessionController<
      { x: number; y: number },
      { x: number; y: number }
    >({
      windowTarget: win as unknown as Window,
      hasChanged: (origin, draft) => origin.x !== draft.x || origin.y !== draft.y,
      onCommit: (draft) => {
        releasedOrder.push("commit");
        committed.push(draft);
      },
      onCancel: (origin) => {
        releasedOrder.push("cancel");
        cancelled.push(origin);
      },
    });

    // Right / middle click rejected
    expect(isPrimaryPointerEvent({ button: 2 })).toBe(false);
    expect(isPrimaryPointerEvent({ button: 1 })).toBe(false);
    expect(isPrimaryPointerEvent({ button: 0 })).toBe(true);
    expect(
      session.begin({
        pointerId: 1,
        button: 2,
        origin: { x: 10, y: 10 },
        initialDraft: { x: 10, y: 10 },
        target: captureTarget as unknown as Element,
      }),
    ).toBe(false);

    // Begin primary drag with pointerId 1
    expect(
      session.begin({
        pointerId: 1,
        button: 0,
        origin: { x: 10, y: 10 },
        initialDraft: { x: 10, y: 10 },
        target: captureTarget as unknown as Element,
      }),
    ).toBe(true);
    expect(win.count("keydown", true)).toBe(1);

    // Second pointer cannot hijack, move, or end active drag
    expect(
      session.begin({
        pointerId: 2,
        button: 0,
        origin: { x: 99, y: 99 },
        initialDraft: { x: 99, y: 99 },
      }),
    ).toBe(false);
    expect(session.update(2, { x: 99, y: 99 })).toBe(false);
    expect(session.commit(2).committed).toBe(false);
    expect(session.cancel(2)).toBe(false);
    expect(session.isActive()).toBe(true);

    // Same-tick rapid move -> commit uses latest synchronous draft
    expect(session.update(1, { x: 25, y: 30 })).toBe(true);
    expect(session.update(1, { x: 80, y: 45 })).toBe(true);
    const commitRes = session.commit(1);
    expect(commitRes.committed).toBe(true);
    expect(committed).toEqual([{ x: 80, y: 45 }]);
    // State cleared BEFORE releasePointerCapture so re-entrant cancel did NOT fire onCancel
    expect(cancelled).toHaveLength(0);
    expect(releasedOrder).toEqual(["release:1", "commit"]);
    expect(win.count("keydown", true)).toBe(0);

    // Return-to-origin commits 0 times
    expect(
      session.begin({
        pointerId: 3,
        button: 0,
        origin: { x: 50, y: 50 },
        initialDraft: { x: 50, y: 50 },
      }),
    ).toBe(true);
    session.update(3, { x: 70, y: 60 });
    session.update(3, { x: 50, y: 50 });
    expect(session.commit(3).committed).toBe(false);
    expect(committed).toHaveLength(1);

    // IME Escape does NOT cancel drag; non-composing Escape cancels & stopsImmediatePropagation
    expect(
      session.begin({
        pointerId: 7, // throws in setPointerCapture; must not crash
        button: 0,
        origin: { x: 12, y: 34 },
        initialDraft: { x: 12, y: 34 },
        target: captureTarget as unknown as Element,
      }),
    ).toBe(true);
    session.update(7, { x: 90, y: 90 });
    const imeEsc = win.dispatch("keydown", { key: "Escape", isComposing: true });
    expect(imeEsc.stoppedImmediate).toBe(false);
    expect(session.isActive()).toBe(true);

    const realEsc = win.dispatch("keydown", { key: "Escape", isComposing: false, keyCode: 27 });
    expect(realEsc.prevented).toBe(true);
    expect(realEsc.stoppedImmediate).toBe(true);
    expect(session.isActive()).toBe(false);
    expect(cancelled).toEqual([{ x: 12, y: 34 }]);
    expect(committed).toHaveLength(1);
    expect(win.count("keydown", true)).toBe(0);

    // Window blur cancels active drag cleanly
    expect(
      session.begin({
        pointerId: 8,
        button: 0,
        origin: { x: 5, y: 6 },
        initialDraft: { x: 5, y: 6 },
      }),
    ).toBe(true);
    win.dispatch("blur");
    expect(session.isActive()).toBe(false);
    expect(cancelled).toEqual([
      { x: 12, y: 34 },
      { x: 5, y: 6 },
    ]);

    // Helper safety checks
    expect(trySetPointerCaptureSafe(captureTarget as unknown as Element, 7)).toBe(false);
    expect(tryReleasePointerCaptureSafe(captureTarget as unknown as Element, 7)).toBe(false);

    const cleanup = attachActiveDragWindowGuards({
      windowTarget: win as unknown as Window,
      onEscapeCancel: () => {},
      onBlurCancel: () => {},
      onPointerMove: () => {},
      onPointerUp: () => {},
      onPointerCancel: () => {},
    });
    expect(win.count("pointermove")).toBe(1);
    cleanup();
    cleanup(); // idempotent
    expect(win.count("pointermove")).toBe(0);
    expect(win.count("keydown", true)).toBe(0);
  });

  it("先行 useStudioShortcuts 登録下でもモーダル内ドラッグ中 Escape がドラッグだけを取り消し、次の非ドラッグ Escape でモーダルを閉じる", () => {
    const win = makeFakeWindowTarget();
    const modalClosed = vi.fn();
    const dragCancelled = vi.fn();
    const unregisterModal = registerModalEscapeHandler(modalClosed);
    const mockStudio = { exportModalOpen: false } as unknown as StudioStateController;

    const sliderCtrl = createRangeSliderDraftController({
      windowTarget: win as unknown as Window,
      registerModalEscape: registerModalEscapeHandler,
    });
    const onCommit = vi.fn();

    sliderCtrl.beginDrag({
      key: "cam.pos.0",
      pointerId: 10,
      button: 0,
      originValue: 0,
      extra: undefined,
      onCommit,
    });
    sliderCtrl.change({
      key: "cam.pos.0",
      value: 1.5,
      originValue: 0,
      extra: undefined,
      onCommit,
    });

    // Simulate useStudioShortcuts capture handler firing FIRST (same as real App.tsx mount order)
    const handledWhileDragging = handleStudioPriorityShortcutKeyDown(
      {
        key: "Escape",
        code: "Escape",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        target: null,
        preventDefault: () => {},
        stopImmediatePropagation: () => {},
      },
      mockStudio,
    );
    expect(handledWhileDragging).toBe(true);
    expect(modalClosed).toHaveBeenCalledTimes(0);
    expect(sliderCtrl.isAnyDragging()).toBe(false);
    expect(onCommit).toHaveBeenCalledTimes(0);

    // Trailing onChange after Escape is suppressed until fresh pointerdown / pointerup / keydown
    expect(sliderCtrl.isKeySuppressed("cam.pos.0")).toBe(true);
    sliderCtrl.change({
      key: "cam.pos.0",
      value: 2.0,
      originValue: 0,
      extra: undefined,
      onCommit,
    });
    expect(onCommit).toHaveBeenCalledTimes(0);

    // Capture pointerdown clears suppression so subsequent interactions never stall
    win.dispatch("pointerdown", { pointerId: 11 });
    expect(sliderCtrl.isKeySuppressed("cam.pos.0")).toBe(false);

    // Next Escape (not dragging) closes the modal!
    const handledAfterDrag = handleStudioPriorityShortcutKeyDown(
      {
        key: "Escape",
        code: "Escape",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        isComposing: false,
        target: null,
        preventDefault: () => {},
        stopImmediatePropagation: () => {},
      },
      mockStudio,
    );
    expect(handledAfterDrag).toBe(true);
    expect(modalClosed).toHaveBeenCalledTimes(1);

    // Eyedropper standby (preemptModalEscape: false) must NOT falsely activate modal Escape stack
    unregisterModal();
    expect(hasActiveModalEscapeHandler()).toBe(false);
    const cleanupEyedropper = attachActiveDragWindowGuards({
      windowTarget: win as unknown as Window,
      preemptModalEscape: false,
      onEscapeCancel: dragCancelled,
      onBlurCancel: dragCancelled,
    });
    expect(hasActiveModalEscapeHandler()).toBe(false);
    win.dispatch("keydown", { key: "Escape", isComposing: false, keyCode: 27 });
    expect(dragCancelled).toHaveBeenCalledTimes(1);
    cleanupEyedropper();
  });

  it("レンジスライダードラフト制御器と背景閉じガードが全エッジケースを正しく処理する", () => {
    const win = makeFakeWindowTarget();
    const committed: number[] = [];
    const slider = createRangeSliderDraftController({
      windowTarget: win as unknown as Window,
      registerModalEscape: registerModalEscapeHandler,
    });
    const commitFn = (next: number) => committed.push(next);

    // Drag collects mid-drag changes (0 commits) and commits latest once on pointerup
    slider.beginDrag({
      key: "feather",
      pointerId: 1,
      button: 0,
      originValue: 2,
      extra: undefined,
      onCommit: commitFn,
    });
    slider.change({
      key: "feather",
      value: 5,
      originValue: 2,
      extra: undefined,
      onCommit: commitFn,
    });
    slider.change({
      key: "feather",
      value: 9,
      originValue: 2,
      extra: undefined,
      onCommit: commitFn,
    });
    expect(committed).toEqual([]);
    expect(slider.getDraftEntry()).toEqual({ key: "feather", value: 9 });
    expect(slider.commitDrag(2)).toBe(false); // wrong pointerId ignored
    expect(slider.commitDrag(1)).toBe(true);
    expect(committed).toEqual([9]);

    // Return-to-origin commits 0 times
    slider.beginDrag({
      key: "feather",
      pointerId: 3,
      button: 0,
      originValue: 9,
      extra: undefined,
      onCommit: commitFn,
    });
    slider.change({
      key: "feather",
      value: 14,
      originValue: 9,
      extra: undefined,
      onCommit: commitFn,
    });
    slider.change({
      key: "feather",
      value: 9,
      originValue: 9,
      extra: undefined,
      onCommit: commitFn,
    });
    expect(slider.commitDrag(3)).toBe(false);
    expect(committed).toEqual([9]);

    // Non-drag change (keyboard / programmatic fill) commits immediately
    slider.change({
      key: "feather",
      value: 12,
      originValue: 9,
      extra: undefined,
      onCommit: commitFn,
    });
    expect(committed).toEqual([9, 12]);
    slider.dispose();

    // Backdrop close guard rejects right-click, inner-press->backdrop-up, blur, second pointer, off-backdrop release
    const closeSpy = vi.fn();
    const backdrop = createBackdropCloseGuardController({
      windowTarget: win as unknown as Window,
      onClose: closeSpy,
    });

    backdrop.pointerDown({ pointerId: 1, button: 2, isBackdropTarget: true });
    backdrop.pointerUp({ pointerId: 1, button: 2, isBackdropTarget: true });
    expect(closeSpy).toHaveBeenCalledTimes(0);

    backdrop.pointerDown({ pointerId: 2, button: 0, isBackdropTarget: false });
    backdrop.pointerUp({ pointerId: 2, button: 0, isBackdropTarget: true });
    expect(closeSpy).toHaveBeenCalledTimes(0);

    backdrop.pointerDown({ pointerId: 3, button: 0, isBackdropTarget: true });
    win.dispatch("blur");
    backdrop.pointerUp({ pointerId: 3, button: 0, isBackdropTarget: true });
    expect(closeSpy).toHaveBeenCalledTimes(0);

    // Off-backdrop window pointerup clears stale pressed state so subsequent pointer works
    backdrop.pointerDown({ pointerId: 4, button: 0, isBackdropTarget: true });
    win.dispatch("pointerup", { pointerId: 4 });
    expect(backdrop.isPressed()).toBe(false);

    // Second pointer cannot close while first pointer holds backdrop
    backdrop.pointerDown({ pointerId: 5, button: 0, isBackdropTarget: true });
    expect(backdrop.pointerUp({ pointerId: 6, button: 0, isBackdropTarget: true })).toBe(false);
    expect(backdrop.pointerUp({ pointerId: 5, button: 0, isBackdropTarget: true })).toBe(true);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    backdrop.reset();
  });
});

describe("Issue #692 シナリオ 1〜4: ストア・エンジン層の無変更保護と副次プロパティ維持", () => {
  it("シナリオ 1: clipSpeedRampStore は同値・同尺更新で applied 維持・履歴/通知 0 回、未登録既定値更新も登録 0 回", () => {
    const emits: number[] = [];
    const unsub = subscribeClipSpeedRampStore(() => emits.push(1));

    // Unregistered clip with default config -> no-op
    clipSpeedRampActions.setClipConfig("unregistered", createDefaultSpeedRampConfig(), 4000);
    expect(clipSpeedRampActions.hasClipState("unregistered")).toBe(false);
    expect(emits).toHaveLength(0);
    expect(clipSpeedRampActions.getHistoryStatus("unregistered").undoCount).toBe(0);

    const cfg = applySpeedRampPreset("hero-slow-drop", 4000);
    clipSpeedRampActions.recordApplied("clip-1", cfg, 4000, 3200, true);
    emits.length = 0;

    // Exact same config + duration keeps applied: true and emits 0 times
    clipSpeedRampActions.setClipConfig("clip-1", cfg, 4000);
    expect(clipSpeedRampActions.getClipState("clip-1").applied).toBe(true);
    expect(clipSpeedRampActions.getHistoryStatus("clip-1").undoCount).toBe(0);
    expect(emits).toHaveLength(0);

    // Same interpolation & same recordApplied emit 0 times
    clipSpeedRampActions.setInterpolation("clip-1", cfg.interpolation, 4000);
    clipSpeedRampActions.recordApplied("clip-1", cfg, 4000, 3200, true);
    expect(emits).toHaveLength(0);

    // Real change still works and clears applied
    clipSpeedRampActions.toggleReverse("clip-1", 4000);
    expect(clipSpeedRampActions.getClipState("clip-1").applied).toBe(false);
    expect(clipSpeedRampActions.getHistoryStatus("clip-1").undoCount).toBe(1);
    expect(emits).toHaveLength(1);
    unsub();
  });

  it("シナリオ 2: depthCameraStore は同値パッチと未登録解除で通知・IPC 0 回、enabled:false と follow_clip を維持", () => {
    const ipc = {
      setDepthCamera: vi.fn(async () => {}),
      setClipDepthPlane: vi.fn(async () => {}),
    };
    depthCameraStoreActions.setIpcBridge(ipc);
    const emits: number[] = [];
    const unsub = subscribeDepthCamera(() => emits.push(1));

    const initial = getDepthCameraState().camera;
    depthCameraStoreActions.updateCamera({
      cameraPosition: [...initial.cameraPosition],
      cameraFovYDeg: initial.cameraFovYDeg,
      dofFocusMode: initial.dofFocusMode,
    });
    expect(emits).toHaveLength(0);
    expect(ipc.setDepthCamera).not.toHaveBeenCalled();
    expect(getDepthCameraState().camera.enabled).toBe(false);
    expect(getDepthCameraState().camera.dofFocusMode).toBe("follow_clip");

    // Unregistered null clear -> 0 emit, 0 IPC
    depthCameraStoreActions.setClipPlane("missing_clip", null);
    expect(emits).toHaveLength(0);
    expect(ipc.setClipDepthPlane).not.toHaveBeenCalled();

    // Register plane, then repeat identical patch -> 0 extra emit / IPC
    depthCameraStoreActions.setClipPlane("clip_a", { enabled: true, depthZ: -2.0 });
    expect(emits).toHaveLength(1);
    expect(ipc.setClipDepthPlane).toHaveBeenCalledTimes(1);
    depthCameraStoreActions.setClipPlane("clip_a", { enabled: true, depthZ: -2.0 });
    expect(emits).toHaveLength(1);
    expect(ipc.setClipDepthPlane).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("シナリオ 3: trackMatteStore は同値更新・未登録 null 解除・同値 UI 操作で通知・IPC 0 回", () => {
    const timeline = makeTwoClipTimeline();
    const ipc = { setClipTrackMatte: vi.fn(async () => {}) };
    trackMatteStoreActions.setIpcBridge(ipc);
    const emits: number[] = [];
    const unsub = subscribeTrackMatte(() => emits.push(1));

    // No-op UI & demo actions
    trackMatteStoreActions.closeStudioModal();
    trackMatteStoreActions.selectFillClip(null);
    trackMatteStoreActions.setPreviewViewMode("composite");
    trackMatteStoreActions.updateDemoSettings({
      mode: "alpha",
      featherPx: 0,
      hideMatteSource: true,
    });
    trackMatteStoreActions.setClipTrackMatte("clip_unknown", null, timeline);
    expect(emits).toHaveLength(0);
    expect(ipc.setClipTrackMatte).not.toHaveBeenCalled();

    // Real set then identical repeat -> exactly 1 emit & 1 IPC
    const spec = {
      matteClipId: "clip_matte",
      mode: "alpha" as const,
      hideMatteSource: true,
      featherPx: 4,
      enabled: true,
    };
    expect(trackMatteStoreActions.setClipTrackMatte("clip_fill", spec, timeline)).toBe(true);
    expect(emits).toHaveLength(1);
    expect(ipc.setClipTrackMatte).toHaveBeenCalledTimes(1);

    expect(trackMatteStoreActions.setClipTrackMatte("clip_fill", spec, timeline)).toBe(true);
    expect(emits).toHaveLength(1);
    expect(ipc.setClipTrackMatte).toHaveBeenCalledTimes(1);

    trackMatteStoreActions.openStudioModal("clip_fill");
    expect(emits).toHaveLength(2);
    trackMatteStoreActions.openStudioModal("clip_fill");
    expect(emits).toHaveLength(2);
    expect(getTrackMatteState().studioModalOpen).toBe(true);
    unsub();
  });

  it("シナリオ 4: boneDeformEvalEngine/Store は同値パッチでフラグ・lastNotice・simulationReuseCount:null・localStorage を汚さない", () => {
    const storage = makeFakeMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
    });
    boneDeformEvalActions.resetAllForTest(true);

    // Engine level no-op keeps independentlyModified / trialAdjusted false
    const base = createDefaultBoneDeformProjectState();
    const scene0 = base.scenes[0];
    const sceneRes = editSceneIndependently(base, 0, {
      angles: { elbowDeg: scene0.angles.elbowDeg },
      sleeveCorrection: scene0.sleeveCorrection,
    });
    expect(sceneRes.ok).toBe(true);
    expect(sceneRes.state.scenes[0].independentlyModified).toBe(false);
    expect(sceneRes.state).toBe(base);

    const costumeSlot = base.costumeSlots.long_coat;
    const costumeRes = adjustCostumeComparisonSlot(base, "long_coat", {
      trialPivotOffsetX: costumeSlot.trialPivotOffsetX,
      sleeveCorrection: costumeSlot.sleeveCorrection,
    });
    expect(costumeRes.ok).toBe(true);
    expect(costumeRes.state.costumeSlots.long_coat.trialAdjusted).toBe(false);
    expect(costumeRes.state).toBe(base);

    // Store level no-op keeps lastNotice, activeMotionPreset, simulationReuseCount: null, 0 storage writes
    const emits: number[] = [];
    const unsub = subscribeBoneDeformEvalState(() => emits.push(1));
    const projId = "proj-692";
    const before = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projId);
    const prevNotice = getBoneDeformEvalState().lastNotice;
    storage.writes = 0;

    boneDeformEvalActions.setSplitPercent(before.splitPercent, projId);
    boneDeformEvalActions.setSimulationReuseCount(null, projId);
    boneDeformEvalActions.setLiveAngles({ shoulderDeg: before.liveAngles.shoulderDeg }, projId);
    boneDeformEvalActions.editScenePose(
      0,
      { angles: { elbowDeg: before.scenes[0].angles.elbowDeg } },
      projId,
    );
    boneDeformEvalActions.adjustCostumeTrial(
      "long_coat",
      { trialPivotOffsetX: before.costumeSlots.long_coat.trialPivotOffsetX },
      projId,
    );

    expect(emits).toHaveLength(0);
    expect(storage.writes).toBe(0);
    expect(getBoneDeformEvalState().lastNotice).toBe(prevNotice);
    const after = resolveProjectBoneDeformEval(getBoneDeformEvalState(), projId);
    expect(after.activeMotionPreset).toBe(before.activeMotionPreset);
    expect(after.simulationReuseCount).toBeNull();
    expect(after.scenes[0].independentlyModified).toBe(false);
    expect(after.costumeSlots.long_coat.trialAdjusted).toBe(false);
    expect(storage.getItem(PHOTO_BONE_DEFORM_EVAL_STORAGE_KEY)).toBeNull();
    unsub();
  });
});

describe("Issue #692 シナリオ 1〜7: 対象 7 画面の既存契約維持とガード配線", () => {
  it("7 画面すべてが安全描画され、モーダル既存テスト契約（raw window keydown 禁止・onCloseRef・背景ガード）を保ちつつ共通ガードを接続する", () => {
    const timeline = makeTwoClipTimeline();
    const mockStudio = {
      timeline,
      playheadMs: 0,
      selectedClipId: "clip_fill",
      loadedImages: new Map(),
      setPlayheadMs: () => {},
    } as unknown as Parameters<typeof DepthCameraStudioModal>[0]["studio"];

    // Smoke SSR renders
    expect(
      renderToStaticMarkup(
        createElement(SpeedRampPanel, {
          clipId: "clip_fill",
          sourceDurationMs: 4000,
          playheadOffsetMs: 500,
          config: createDefaultSpeedRampConfig(),
          onChange: () => {},
        }),
      ),
    ).toContain('data-testid="speed-ramp-panel"');

    expect(
      renderToStaticMarkup(
        createElement(DepthCameraStudioModal, {
          studio: mockStudio,
          open: true,
          onClose: () => {},
        }),
      ),
    ).toContain('data-testid="depth-camera-studio-modal"');

    trackMatteStoreActions.openStudioModal("clip_fill");
    expect(
      renderToStaticMarkup(createElement(TrackMatteStudioModal, { studio: mockStudio })),
    ).toContain('data-testid="track-matte-studio-modal"');

    expect(
      renderToStaticMarkup(
        createElement(BoneDeformEvalStudioModal, {
          open: true,
          projectId: "proj-692",
          onClose: () => {},
        }),
      ),
    ).toContain('data-testid="bone-deform-eval-studio-modal"');

    expect(
      renderToStaticMarkup(
        createElement(LiquifyPanel, {
          config: createDefaultLiquifyConfig(),
          onChange: () => {},
        }),
      ),
    ).toContain('data-testid="liquify-panel"');

    expect(
      renderToStaticMarkup(
        createElement(ColorMatchWipePanel, {
          config: createDefaultColorMatchWipeConfig(),
          onChange: () => {},
        }),
      ),
    ).toContain('data-testid="color-match-wipe-panel"');

    const cuts = createDefaultStoryboardCuts();
    expect(
      renderToStaticMarkup(
        createElement(CutReviewComparePanel, {
          cuts,
          selectedCutId: cuts[0]?.cutId ?? null,
          playheadMs: 0,
          fps: 30,
          annotations: [],
          sharedReferenceMaster: createDefaultSharedReferenceMaster(),
          onSelectCut: () => {},
          onSetPlayheadMs: () => {},
          onRegisterCutVersion: () => null,
          onAdoptCutVersion: () => {},
          onRollbackCutVersion: () => {},
          onSetCutVersionStatus: () => {},
          onAddAnnotation: () => null,
          onSetAnnotationStatus: () => {},
          onRemoveAnnotation: () => {},
          onJumpToAnnotation: () => null,
        }),
      ),
    ).toContain('data-testid="cut-review-compare-panel"');

    // All 7 panels must wire studioCanvasPointerGuards & modals must NOT attach raw window keydown
    const files = [
      "src/features/timeline/SpeedRampPanel.tsx",
      "src/features/timeline/DepthCameraStudioModal.tsx",
      "src/features/timeline/TrackMatteStudioModal.tsx",
      "src/features/photo/BoneDeformEvalStudioModal.tsx",
      "src/features/photo/LiquifyPanel.tsx",
      "src/features/color/ColorMatchWipePanel.tsx",
      "src/features/storyboard/CutReviewComparePanel.tsx",
    ];
    for (const rel of files) {
      const src = readRepoFile(rel);
      expect(src, `${rel} must import studioCanvasPointerGuards`).toContain(
        "studioCanvasPointerGuards",
      );
      expect(src, `${rel} must not contain raw window keydown listener`).not.toMatch(
        /window\.addEventListener\(\s*["']keydown["']/,
      );
    }

    // CutReviewComparePanel must attach pointer cancel & lost capture on all 3 compare stages
    const reviewSrc = readRepoFile("src/features/storyboard/CutReviewComparePanel.tsx");
    expect((reviewSrc.match(/onPointerCancel=/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((reviewSrc.match(/onLostPointerCapture=/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((reviewSrc.match(/isImeComposingStudioKey/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});
