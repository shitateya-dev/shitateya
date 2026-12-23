import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../app/pointerImeGuards";
import { createDefaultFairlightChain } from "../features/audio/audioDspTypes";
import {
  handleFairlightStudioKeyDown,
  haveEqBandsChanged,
} from "../features/audio/FairlightRackPanel";
import { fairlightStudioActions } from "../features/audio/fairlightStudioStore";
import { handleScene3DStudioKeyDown } from "../features/scene3d/Scene3DStudioPanel";
import {
  getScene3DHistoryStatus,
  getScene3DState,
  scene3dActions,
} from "../features/scene3d/scene3dStore";
import { haveColorCurvesChanged } from "../features/timeline/ColorCurvesPanel";
import { handleColorWheelsKeyDown } from "../features/timeline/ColorWheelsPanel";
import { buildColorCurvesPresetSpec } from "../features/timeline/colorCurvesEngine";
import {
  colorCurvesActions,
  getClipColorCurvesHistoryCounts,
  getColorCurvesStoreSnapshot,
} from "../features/timeline/colorCurvesStore";
import { handleMultiTrackTimelineKeyDown } from "../features/timeline/MultiTrackTimeline";
import {
  clearClipAudioFadeOverride,
  getAudioMixerState,
  setClipAudioFade,
} from "../features/timeline/playbackEngine";

const REPO_ROOT = resolve(__dirname, "../..");

function readSource(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), "utf-8");
}

function makeKeyEvent(
  overrides: Partial<{
    key: string;
    code: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    isComposing: boolean;
    nativeEvent: { isComposing?: boolean };
    keyCode: number;
    defaultPrevented: boolean;
    target: EventTarget | null;
  }> = {},
) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  return {
    key: "m",
    code: "KeyM",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 77,
    defaultPrevented: false,
    target: null,
    preventDefault,
    stopPropagation,
    ...overrides,
  };
}

describe("Issue #676: タイムライン・音声・色調整・立体編集の直接操作安全化と履歴保護", () => {
  beforeEach(() => {
    scene3dActions.reset();
    fairlightStudioActions.resetForTesting();
    colorCurvesActions.resetAll({ clearStorage: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("シナリオ 1: タイムラインショートカットが IME 変換中に誤作動せず preventDefault も呼ばず、非変換中は動作する", () => {
    const quickAddMarker = vi.fn();
    const handlers = {
      quickAddMarker,
      setInPoint: vi.fn(),
      setOutPoint: vi.fn(),
      clearInOutRange: vi.fn(),
      rippleDelete: vi.fn(),
      selectTrimMode: vi.fn(),
      playheadMs: 1200,
    };
    const studio = {
      workspace: "timeline" as const,
      activeStudioMode: "timeline" as const,
      exportModalOpen: false,
    };

    const composingCases = [
      makeKeyEvent({ key: "m", code: "KeyM", isComposing: true }),
      makeKeyEvent({ key: "m", code: "KeyM", nativeEvent: { isComposing: true } }),
      makeKeyEvent({ key: "m", code: "KeyM", keyCode: 229 }),
    ];

    for (const ev of composingCases) {
      expect(handleMultiTrackTimelineKeyDown(ev, studio, handlers)).toBe(false);
      expect(ev.preventDefault).not.toHaveBeenCalled();
    }
    expect(quickAddMarker).not.toHaveBeenCalled();

    const normal = makeKeyEvent({ key: "m", code: "KeyM" });
    expect(handleMultiTrackTimelineKeyDown(normal, studio, handlers)).toBe(true);
    expect(normal.preventDefault).toHaveBeenCalledTimes(1);
    expect(quickAddMarker).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 1〜3: タイムライン・ミキサー・Fairlight・カラーホイールが pointercancel / lostpointercapture / blur / Escape 復元を備える", () => {
    const timelineSrc = readSource("src/features/timeline/MultiTrackTimeline.tsx");
    const mixerSrc = readSource("src/features/timeline/AudioMixerPanel.tsx");
    const fairlightMixerSrc = readSource("src/features/audio/FairlightMixerConsole.tsx");
    const fairlightRackSrc = readSource("src/features/audio/FairlightRackPanel.tsx");
    const wheelsSrc = readSource("src/features/timeline/ColorWheelsPanel.tsx");
    const curvesSrc = readSource("src/features/timeline/ColorCurvesPanel.tsx");
    const scene3dSrc = readSource("src/features/scene3d/Scene3DStudioPanel.tsx");

    // All interactive surfaces must handle lostpointercapture and attach Escape/blur abort guards
    for (const [name, src] of [
      ["MultiTrackTimeline", timelineSrc],
      ["AudioMixerPanel", mixerSrc],
      ["FairlightMixerConsole", fairlightMixerSrc],
      ["FairlightRackPanel", fairlightRackSrc],
      ["ColorWheelsPanel", wheelsSrc],
      ["Scene3DStudioPanel", scene3dSrc],
    ] as const) {
      expect(src, `${name} should handle onLostPointerCapture`).toContain("onLostPointerCapture");
      expect(src, `${name} should use attachActiveDragAbortListeners`).toContain(
        "attachActiveDragAbortListeners",
      );
    }

    expect(curvesSrc).toContain("attachActiveDragAbortListeners");
    expect(curvesSrc).toContain("onLostPointerCapture");
    expect(curvesSrc).toContain("draftSpec");
    expect(fairlightRackSrc).toContain("draftEqChain");
    expect(fairlightMixerSrc).not.toContain("onPointerCancel={handlePointerUp}");

    // B1: clip body & subtitle body pointerdown guard left button and double-drag
    expect(timelineSrc).toMatch(
      /const handleClipBodyPointerDown = [\s\S]{0,220}if \(e\.button !== 0 \|\| dragStateRef\.current\) return;/,
    );
    expect(timelineSrc).toMatch(
      /const handleSubtitleBodyPointerDown = [\s\S]{0,220}if \(e\.button !== 0 \|\| dragStateRef\.current\) return;/,
    );
    // B2: fade drag never mutates global clipFades during pointermove & writes both ends on commit
    expect(timelineSrc).toContain(
      "fadeInMs: active.currentFadeInMs, fadeOutMs: active.oppositeFadeOutMs",
    );
    expect(timelineSrc).toContain(
      "fadeInMs: active.oppositeFadeInMs, fadeOutMs: active.currentFadeOutMs",
    );
    expect(timelineSrc).not.toMatch(
      /if \(activeDrag\.kind === "fade-in"\) \{[\s\S]{0,400}setClipAudioFade\(/,
    );
    // B3: synchronous dragStateRef update helper (no raw setDragState left)
    expect(timelineSrc).not.toContain("setDragState({");
    expect(timelineSrc).toContain("const activeDrag = dragStateRef.current;");
    // N1: ruler scrub window fallback & guard against concurrent clip drag
    expect(timelineSrc).toContain(
      "if (e.button !== 0 || scrubbingRef.current || dragStateRef.current) return;",
    );
    expect(timelineSrc).toContain("if (!isRulerScrubbing || rulerCapturedRef.current) return;");
  });

  it("シナリオ 4 & 5（振る舞い検証）: プリセット付き元位置戻しカーブ 0 コミット & EQ 無変更/変更判定", () => {
    const presetSpec = buildColorCurvesPresetSpec("teal_orange_cinema");
    // Simulate drag moving and returning a point back to exact original coordinates while clearing presetId/enabling
    const returnedPresetSpec = {
      ...presetSpec,
      enabled: true,
      presetId: null,
      hue_vs_hue: presetSpec.hue_vs_hue.map((pt) => ({ ...pt })),
      hue_vs_sat: presetSpec.hue_vs_sat.map((pt) => ({ ...pt })),
      hue_vs_lum: presetSpec.hue_vs_lum.map((pt) => ({ ...pt })),
      lum_vs_sat: presetSpec.lum_vs_sat.map((pt) => ({ ...pt })),
    };
    expect(haveColorCurvesChanged(presetSpec, returnedPresetSpec)).toBe(false);
    // Same check from disabled preset
    expect(haveColorCurvesChanged({ ...presetSpec, enabled: false }, returnedPresetSpec)).toBe(
      false,
    );
    // Actual point shift is detected
    const modifiedSpec = {
      ...returnedPresetSpec,
      hue_vs_hue: [{ x: 0.35, y: 0.25 }],
    };
    expect(haveColorCurvesChanged(presetSpec, modifiedSpec)).toBe(true);

    // EQ band change detection: unchanged / tiny epsilon vs real move
    const baseChain = createDefaultFairlightChain();
    expect(haveEqBandsChanged(baseChain, { ...baseChain, eq: { ...baseChain.eq } })).toBe(false);
    const movedChain = {
      ...baseChain,
      eq: {
        ...baseChain.eq,
        bands: baseChain.eq.bands.map((b, i) =>
          i === 3 ? { ...b, frequencyHz: 1120, gainDb: 12.5 } : b,
        ) as typeof baseChain.eq.bands,
      },
    };
    expect(haveEqBandsChanged(baseChain, movedChain)).toBe(true);
    expect(
      haveEqBandsChanged(baseChain, { ...baseChain, eq: { ...baseChain.eq, enabled: false } }),
    ).toBe(true);
  });

  it("シナリオ 4: Fairlight ショートカットが IME 変換中に誤作動せず preventDefault も呼ばない", () => {
    const pid = "proj-ime-676";
    const baseChain = createDefaultFairlightChain();
    fairlightStudioActions.setAudioChain(pid, "master", { ...baseChain, outputGainDb: 3 });
    fairlightStudioActions.setAudioChain(pid, "master", { ...baseChain, outputGainDb: 6 });

    const composingCases = [
      makeKeyEvent({ key: "z", code: "KeyZ", ctrlKey: true, isComposing: true }),
      makeKeyEvent({
        key: "z",
        code: "KeyZ",
        ctrlKey: true,
        nativeEvent: { isComposing: true },
      }),
      makeKeyEvent({ key: "z", code: "KeyZ", ctrlKey: true, keyCode: 229 }),
    ];

    for (const ev of composingCases) {
      expect(handleFairlightStudioKeyDown(ev, pid)).toBe(false);
      expect(ev.preventDefault).not.toHaveBeenCalled();
    }

    const normal = makeKeyEvent({ key: "z", code: "KeyZ", ctrlKey: true });
    expect(handleFairlightStudioKeyDown(normal, pid)).toBe(true);
    expect(normal.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 5: トーンカーブ履歴が既存 15 件以上＋Redo 状態を保持したまま 1 回のドラッグ確定で 1 件だけ増える", () => {
    const pid = "proj-curves-676";
    const clipId = "clip-1";
    const baseSpec = buildColorCurvesPresetSpec("teal_orange_cinema");

    // Seed 18 past entries + 1 redo entry
    for (let i = 1; i <= 19; i += 1) {
      colorCurvesActions.setClipColorCurves(pid, clipId, {
        ...baseSpec,
        hue_vs_hue: [{ x: i / 20, y: 0.1 }],
      });
    }
    expect(colorCurvesActions.undo(pid, clipId)).not.toBeNull();
    const before = getClipColorCurvesHistoryCounts(getColorCurvesStoreSnapshot(), pid, clipId);
    expect(before.undoCount).toBe(18);
    expect(before.redoCount).toBe(1);

    // Committing a single finalized drag spec adds exactly 1 undo step and keeps all 18 prior entries
    colorCurvesActions.setClipColorCurves(pid, clipId, {
      ...baseSpec,
      hue_vs_hue: [{ x: 0.42, y: 0.35 }],
    });
    const after = getClipColorCurvesHistoryCounts(getColorCurvesStoreSnapshot(), pid, clipId);
    expect(after.undoCount).toBe(19);
    expect(after.redoCount).toBe(0);

    // ColorWheels Shift+D IME guard & normal toggle
    const onToggleAllBypass = vi.fn();
    const cwCtx = {
      mode: "timeline",
      exportModalOpen: false,
      hasSelectedClip: true,
      onToggleAllBypass,
    };
    for (const ev of [
      makeKeyEvent({ key: "D", code: "KeyD", shiftKey: true, isComposing: true }),
      makeKeyEvent({
        key: "D",
        code: "KeyD",
        shiftKey: true,
        nativeEvent: { isComposing: true },
      }),
      makeKeyEvent({ key: "D", code: "KeyD", shiftKey: true, keyCode: 229 }),
    ]) {
      expect(handleColorWheelsKeyDown(ev, cwCtx)).toBe(false);
      expect(ev.preventDefault).not.toHaveBeenCalled();
    }
    expect(onToggleAllBypass).not.toHaveBeenCalled();
    const normalD = makeKeyEvent({ key: "D", code: "KeyD", shiftKey: true });
    expect(handleColorWheelsKeyDown(normalD, cwCtx)).toBe(true);
    expect(normalD.preventDefault).toHaveBeenCalledTimes(1);
    expect(onToggleAllBypass).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 7: pointerImeGuards 全分岐（IME 判定・安全 capture/release・Escape/blur 単発発火・フェード復元）", () => {
    expect(isImeComposingKeyEvent({ isComposing: true })).toBe(true);
    expect(isImeComposingKeyEvent({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposingKeyEvent({ keyCode: 229 })).toBe(true);
    expect(isImeComposingKeyEvent({ nativeEvent: { keyCode: 229 } })).toBe(true);
    expect(isImeComposingKeyEvent({ key: "Escape", keyCode: 27, isComposing: false })).toBe(false);

    expect(matchesActivePointerId(null, 4)).toBe(true);
    expect(matchesActivePointerId(4, 4)).toBe(true);
    expect(matchesActivePointerId(4, 7)).toBe(false);

    expect(trySetPointerCapture(null, 1)).toBe(false);
    expect(
      trySetPointerCapture(
        {
          setPointerCapture: () => {
            throw new Error("no active pointer");
          },
        },
        1,
      ),
    ).toBe(false);
    const setPointerCapture = vi.fn();
    expect(trySetPointerCapture({ setPointerCapture }, 9)).toBe(true);
    expect(setPointerCapture).toHaveBeenCalledWith(9);

    const releasePointerCapture = vi.fn(() => {
      throw new Error("already released");
    });
    expect(() =>
      releasePointerCaptureSafely({ hasPointerCapture: () => true, releasePointerCapture }, 9),
    ).not.toThrow();
    expect(releasePointerCapture).toHaveBeenCalledWith(9);
    expect(() => releasePointerCaptureSafely({ releasePointerCapture }, null)).not.toThrow();

    // attachActiveDragAbortListeners with mocked window
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const mockWindow = {
      addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(fn);
      },
      removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(fn);
      },
    };
    vi.stubGlobal("window", mockWindow);
    try {
      const onCancel = vi.fn();
      const cleanup = attachActiveDragAbortListeners({ onCancel });

      const dispatch = (type: string, ev: unknown) => {
        for (const fn of listeners.get(type) ?? []) {
          if (typeof fn === "function") fn(ev as Event);
        }
      };

      // IME composing Escape must pass through without preventDefault or cancel
      const imeEsc = makeKeyEvent({ key: "Escape", keyCode: 229 });
      dispatch("keydown", imeEsc);
      expect(imeEsc.preventDefault).not.toHaveBeenCalled();
      expect(imeEsc.stopPropagation).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();

      // Normal Escape cancels exactly once and stops propagation
      const esc = makeKeyEvent({ key: "Escape", keyCode: 27 });
      dispatch("keydown", esc);
      expect(esc.preventDefault).toHaveBeenCalledTimes(1);
      expect(esc.stopPropagation).toHaveBeenCalledTimes(1);
      expect(onCancel).toHaveBeenCalledTimes(1);

      // Simultaneous blur does not double-cancel
      dispatch("blur", {});
      expect(onCancel).toHaveBeenCalledTimes(1);

      cleanup();
      expect(listeners.get("keydown")?.size ?? 0).toBe(0);
      expect(listeners.get("blur")?.size ?? 0).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }

    // Fade override absence vs presence restore
    const clipId = "clip-fade-qa-676";
    clearClipAudioFadeOverride(clipId);
    expect(getAudioMixerState().clipFades[clipId]).toBeUndefined();
    setClipAudioFade(clipId, { fadeInMs: 600 }, 5000);
    expect(getAudioMixerState().clipFades[clipId]?.fadeInMs).toBe(600);
    clearClipAudioFadeOverride(clipId);
    expect(getAudioMixerState().clipFades[clipId]).toBeUndefined();

    setClipAudioFade(clipId, { fadeInMs: 300, fadeOutMs: 400 }, 5000);
    const existingFade = getAudioMixerState().clipFades[clipId];
    expect(existingFade).toBeDefined();
    const saved = existingFade ? { ...existingFade } : { fadeInMs: 0, fadeOutMs: 0 };
    setClipAudioFade(clipId, { fadeInMs: 1200 }, 5000);
    setClipAudioFade(clipId, saved, 5000);
    expect(getAudioMixerState().clipFades[clipId]).toEqual({ fadeInMs: 300, fadeOutMs: 400 });
    clearClipAudioFadeOverride(clipId);
  });

  it("シナリオ 6: scene3dStore のギズモトランザクション中断復元・無変更 0 件・Redo 保持・IME 保護", () => {
    const addedObj = scene3dActions.addPrimitive("cube");
    const objId = addedObj.id;
    const initialObj = getScene3DState().objects.find((o) => o.id === objId);
    if (!initialObj) {
      throw new Error("added cube not found");
    }
    const basePos = initialObj.transform.position;
    const initialX = basePos.x;

    // Create 1 redo entry so we verify cancel/no-op preserves redo stack
    scene3dActions.updateObjectTransform(objId, {
      position: { ...basePos, x: initialX + 5 },
    });
    expect(scene3dActions.undo()).toBe(true);
    const baseUndoCount = getScene3DHistoryStatus().undoCount;
    const baseRedoCount = getScene3DHistoryStatus().redoCount;
    expect(baseRedoCount).toBe(1);

    // Start drag transaction, move object, then cancel -> restored, 0 undo added, redo preserved
    scene3dActions.beginHistoryTransaction("移動キャンセル試験");
    scene3dActions.updateObjectTransform(objId, {
      position: { ...basePos, x: initialX + 12 },
    });
    const cancelTx = (
      scene3dActions as typeof scene3dActions & {
        cancelHistoryTransaction?: () => boolean;
      }
    ).cancelHistoryTransaction;
    expect(typeof cancelTx).toBe("function");
    expect(cancelTx?.()).toBe(true);

    const restoredObj = getScene3DState().objects.find((o) => o.id === objId);
    expect(restoredObj?.transform.position.x).toBe(initialX);
    expect(getScene3DHistoryStatus().undoCount).toBe(baseUndoCount);
    expect(getScene3DHistoryStatus().redoCount).toBe(baseRedoCount);

    // Calling cancel again is idempotent (false)
    expect(cancelTx?.()).toBe(false);

    // Return-to-start drag commits 0 undo and preserves redo
    scene3dActions.beginHistoryTransaction("元位置戻し試験");
    scene3dActions.updateObjectTransform(objId, {
      position: { ...basePos, x: initialX + 3 },
    });
    scene3dActions.updateObjectTransform(objId, {
      position: { ...basePos, x: initialX },
    });
    scene3dActions.endHistoryTransaction();
    expect(getScene3DHistoryStatus().undoCount).toBe(baseUndoCount);
    expect(getScene3DHistoryStatus().redoCount).toBe(baseRedoCount);

    // Next normal drag commits exactly 1 independent undo entry
    scene3dActions.beginHistoryTransaction("通常移動試験");
    scene3dActions.updateObjectTransform(objId, {
      position: { ...basePos, x: initialX + 2 },
    });
    scene3dActions.endHistoryTransaction();
    expect(getScene3DHistoryStatus().undoCount).toBe(baseUndoCount + 1);

    // IME protection on Scene3D shortcuts
    scene3dActions.orbitCamera(25, 10);
    const yawBefore = getScene3DState().camera.yawDeg;
    const composingReset = makeKeyEvent({ key: "r", code: "KeyR", isComposing: true });
    expect(handleScene3DStudioKeyDown(composingReset)).toBe(false);
    expect(composingReset.preventDefault).not.toHaveBeenCalled();
    expect(getScene3DState().camera.yawDeg).toBe(yawBefore);

    const composing229 = makeKeyEvent({ key: "r", code: "KeyR", keyCode: 229 });
    expect(handleScene3DStudioKeyDown(composing229)).toBe(false);
    expect(composing229.preventDefault).not.toHaveBeenCalled();
    expect(getScene3DState().camera.yawDeg).toBe(yawBefore);

    const normalReset = makeKeyEvent({ key: "r", code: "KeyR" });
    expect(handleScene3DStudioKeyDown(normalReset)).toBe(true);
    expect(normalReset.preventDefault).toHaveBeenCalledTimes(1);
    expect(getScene3DState().camera.yawDeg).not.toBe(yawBefore);
  });
});
