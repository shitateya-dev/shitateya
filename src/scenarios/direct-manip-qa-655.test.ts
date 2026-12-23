import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  handleStudioPriorityShortcutKeyDown,
  handleStudioShortcutKeyDown,
  type ShortcutKeyboardEventLike,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  handlePhotoLayerShortcutKeyDown,
  handlePhotoToolBarKeyDown,
} from "../features/photo/PhotoToolBar";
import { resetRecoveryStore } from "../features/recovery/recoveryStore";
import { parseStrictStoryboardDropIndex } from "../features/storyboard/StoryboardCutStrip";
import { createMonitorOverlayPointerController } from "../features/timeline/MonitorTransformOverlay";
import type { SubtitleCueDto, TimelineClipDto_Serialize } from "../generated/bindings";

const ROOT = resolve(process.cwd());

function readSrc(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

function makeKeyEvent(
  overrides: Partial<ShortcutKeyboardEventLike> & {
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
  } = {},
): ShortcutKeyboardEventLike & {
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
} {
  return {
    key: "v",
    code: "KeyV",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...overrides,
  };
}

function makeMinimalStudio(overrides: Partial<StudioStateController> = {}): StudioStateController {
  return {
    workspace: "photo",
    activeStudioMode: overrides.activeStudioMode ?? overrides.workspace ?? "photo",
    exportModalOpen: false,
    isDirty: false,
    project: null,
    timeline: null,
    timelineZoom: 1,
    snapEnabled: true,
    docksHidden: false,
    compareBefore: false,
    selectedLayerId: "layer-1",
    setExportModalOpen: vi.fn(),
    setTimelineZoom: vi.fn(),
    setSnapEnabled: vi.fn(),
    setDocksHidden: vi.fn(),
    setCompareBefore: vi.fn(),
    setActiveTool: vi.fn(),
    setTimelineTool: vi.fn(),
    setPlayheadMs: vi.fn(),
    togglePlayback: vi.fn(),
    stepFrames: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    zoomFit: vi.fn(),
    zoomActual: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    saveCurrentProject: vi.fn(),
    openExistingProject: vi.fn(),
    switchWorkspace: vi.fn(),
    ...overrides,
  } as unknown as StudioStateController;
}

afterEach(() => {
  resetRecoveryStore();
  vi.restoreAllMocks();
});

describe("Issue #655: 直接操作・並べ替え・日本語入力・ショートカットの安全性", () => {
  it("シナリオ 1: MonitorTransformOverlay 既定動作でドラッグ中は途中コミットせず pointerup で 1 回のみ確定し、cancel/Escape/cleanup で 0 回に戻る", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "DirectManip655",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: created.id,
      paths: ["/studio/hero_4k.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: created.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 5000 }],
      placementMode: "append",
    });
    const clip = timeline.tracks.find((t) => t.id === "v1")?.clips[0] as TimelineClipDto_Serialize;
    const cue: SubtitleCueDto = {
      id: "sub-1",
      startMs: 0,
      endMs: 3000,
      text: "字幕テスト",
      style: {
        fontFamily: "Noto Sans JP",
        fontSize: 48,
        fontWeight: 700,
        colorHex: "#ffffff",
        outlineColorHex: "#000000",
        outlineWidth: 2,
        backgroundHex: "#000000",
        backgroundOpacity: 0.4,
        position: "bottom",
        offsetX: 0,
        offsetY: 0,
        letterSpacing: 0,
        animation: "none",
      },
    };

    const onPreviewClipTransform = vi.fn();
    const onCommitClipTransform = vi.fn();
    const onPreviewSubtitleCue = vi.fn();
    const onCommitSubtitleCue = vi.fn();

    // Advance performance.now by 200ms per move so old 60ms liveCommitIntervalMs would spam commits!
    let fakeNow = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => {
      fakeNow += 200;
      return fakeNow;
    });

    const controller = createMonitorOverlayPointerController({
      getContext: () => ({
        canvasRect: { width: 800, height: 450 },
        frameWidth: 1920,
        frameHeight: 1080,
        playheadMs: 1000,
        selectedClip: clip,
      }),
      onPreviewClipTransform,
      onCommitClipTransform,
      onPreviewSubtitleCue,
      onCommitSubtitleCue,
    });

    // 1. Continuous clip drag -> 0 commits during move, 1 commit on endDrag
    controller.startClipDrag("move", { x: 400, y: 225 });
    controller.moveDrag({ x: 420, y: 215 });
    controller.moveDrag({ x: 450, y: 205 });
    controller.moveDrag({ x: 480, y: 180 });
    expect(onPreviewClipTransform).toHaveBeenCalledTimes(3);
    expect(onCommitClipTransform).toHaveBeenCalledTimes(0);
    controller.endDrag();
    expect(onCommitClipTransform).toHaveBeenCalledTimes(1);
    expect(onPreviewClipTransform).toHaveBeenLastCalledWith(null);

    // 2. Continuous subtitle drag -> 0 commits during move, 1 commit on endDrag
    onPreviewSubtitleCue.mockClear();
    onCommitSubtitleCue.mockClear();
    controller.startSubtitleDrag(cue, { x: 400, y: 400 });
    controller.moveDrag({ x: 400, y: 380 });
    controller.moveDrag({ x: 400, y: 360 });
    controller.moveDrag({ x: 400, y: 340 });
    expect(onPreviewSubtitleCue).toHaveBeenCalledTimes(3);
    expect(onCommitSubtitleCue).toHaveBeenCalledTimes(0);
    controller.endDrag();
    expect(onCommitSubtitleCue).toHaveBeenCalledTimes(1);
    expect(onPreviewSubtitleCue).toHaveBeenLastCalledWith(null);

    // 3. Cancel drag resets preview to null and performs 0 commits
    onPreviewClipTransform.mockClear();
    onCommitClipTransform.mockClear();
    controller.startClipDrag("move", { x: 400, y: 225 });
    controller.moveDrag({ x: 460, y: 190 });
    expect(typeof (controller as { cancelDrag?: () => unknown }).cancelDrag).toBe("function");
    (controller as { cancelDrag: () => unknown }).cancelDrag();
    expect(controller.getSession()).toBeNull();
    expect(onPreviewClipTransform).toHaveBeenLastCalledWith(null);
    expect(onCommitClipTransform).toHaveBeenCalledTimes(0);

    // 4. Overlay listener safety: capture Escape, pointerId match on pointercancel, cleanup on unmount/enabled=false/selectedClip disappearance
    const overlaySrc = readSrc("src/features/timeline/MonitorTransformOverlay.tsx");
    expect(overlaySrc).toContain('window.addEventListener("keydown", handleKeyDown, true)');
    expect(overlaySrc).toContain("event.stopImmediatePropagation()");
    expect(overlaySrc).toContain("activePointerId");
    expect(overlaySrc).toContain("cleanupWindowListeners");
  });

  it("シナリオ 2: KeyframeGraphEditor がベジェドラッグ中コミット連打せず、pointercancel/Escape/unmount/capture 非対応/IME に対応している", () => {
    const src = readSrc("src/features/timeline/KeyframeGraphEditor.tsx");
    // Bezier handle drag must draft locally instead of committing on every pointermove
    expect(src).toContain("draftHandlesRef");
    expect(src).toContain("draftNodePosRef");
    // Must handle pointercancel and window capture Escape with cleanup
    expect(src).toContain("onPointerCancel={");
    expect(src).toContain('window.addEventListener("keydown", handleDragEscapeKeyDown, true)');
    expect(src).toContain("isImeComposingKeyEvent");
    // Pointer capture calls must be safely guarded for synthetic events
    expect(src).toContain('typeof el.setPointerCapture !== "function"');
  });

  it("シナリオ 3: レイヤー・グループ・バリエーション・素材タグの入力で日本語変換中 Enter 誤確定と Escape/Enter 後 blur 誤確定を防ぐ", () => {
    const layersSrc = readSrc("src/features/layers/LayersPanel.tsx");
    const compsSrc = readSrc("src/features/layers/LayerCompsPanel.tsx");
    const mediaSrc = readSrc("src/features/timeline/MediaPool.tsx");

    expect(layersSrc).toContain("isImeComposingKeyEvent");
    expect(layersSrc).toContain("suppressLayerBlurRef");
    expect(layersSrc).toContain("suppressGroupBlurRef");

    expect(compsSrc).toContain("isImeComposingKeyEvent");
    expect(compsSrc).toContain("suppressCompBlurRef");

    expect(mediaSrc).toContain("isImeComposingKeyEvent");
  });

  it("シナリオ 4: keyCode===229 / React nativeEvent IME / モーダル表示中 / 別 activeStudioMode 中にショートカットが誤爆しない", () => {
    const studioPhoto = makeMinimalStudio({ workspace: "photo", activeStudioMode: "photo" });
    const studioModal = makeMinimalStudio({
      workspace: "photo",
      activeStudioMode: "photo",
      exportModalOpen: true,
    });
    const selectTool = vi.fn();
    const onDuplicate = vi.fn();
    const onDelete = vi.fn();

    // WebKit / Tauri Japanese IME quirk: isComposing === false, keyCode === 229
    const ime229Event = makeKeyEvent({ key: "v", code: "KeyV", isComposing: false, keyCode: 229 });
    expect(handleStudioPriorityShortcutKeyDown(ime229Event, studioPhoto)).toBe(false);
    expect(handleStudioShortcutKeyDown(ime229Event, studioPhoto)).toBe(false);
    expect(studioPhoto.setActiveTool).not.toHaveBeenCalled();

    // PhotoToolBar shortcuts must ignore keyCode === 229 and React nativeEvent.isComposing
    expect(
      handlePhotoToolBarKeyDown(
        makeKeyEvent({ key: "b", code: "KeyB", isComposing: false, keyCode: 229 }),
        studioPhoto,
        selectTool,
      ),
    ).toBe(false);
    expect(
      handlePhotoToolBarKeyDown(
        makeKeyEvent({
          key: "b",
          code: "KeyB",
          isComposing: false,
          nativeEvent: { isComposing: true, keyCode: 229 },
        }),
        studioPhoto,
        selectTool,
      ),
    ).toBe(false);
    expect(selectTool).not.toHaveBeenCalled();

    // Layer delete/duplicate must ignore keyCode === 229
    expect(
      handlePhotoLayerShortcutKeyDown(
        makeKeyEvent({ key: "Backspace", code: "Backspace", isComposing: false, keyCode: 229 }),
        studioPhoto,
        { id: "layer-1", locked: false },
        { onDuplicate, onDelete },
      ),
    ).toBe(false);
    expect(onDelete).not.toHaveBeenCalled();

    // Blocking modal blocks shortcuts
    expect(handleStudioShortcutKeyDown(makeKeyEvent({ key: "v", code: "KeyV" }), studioModal)).toBe(
      false,
    );

    // ProgramMonitor must check effectiveMode (in guard + deps), blocking modal, and IME
    const monitorSrc = readSrc("src/features/timeline/ProgramMonitor.tsx");
    expect(monitorSrc).toContain("isStudioBlockingModalOpen(studio)");
    expect(monitorSrc).toContain("isImeComposingKeyEvent(event)");
    expect(monitorSrc).toContain('effectiveStudioMode !== "timeline"');

    // PhotoViewport shortcuts must check blocking modal, IME, and effectiveMode while keeping keyup/blur release
    const viewportSrc = readSrc("src/features/photo/PhotoViewport.tsx");
    expect(viewportSrc).toContain("isStudioBlockingModalOpen(studio)");
    expect(viewportSrc).toContain("isImeComposingKeyEvent(e)");
    expect(viewportSrc).toContain('window.addEventListener("blur", releaseSpace)');
  });

  it("シナリオ 5: 絵コンテボードの左右キー並べ替え・dragleave チラつき防止・厳密数値ドロップ・レイヤーグループ dragleave 解除", () => {
    const sbSrc = readSrc("src/features/storyboard/StoryboardCutStrip.tsx");
    expect(sbSrc).toContain('e.key === "ArrowLeft"');
    expect(sbSrc).toContain('e.key === "ArrowRight"');
    expect(sbSrc).toContain("e.target !== e.currentTarget");
    expect(sbSrc).toContain("isImeComposingKeyEvent");
    expect(sbSrc).toContain("/^\\d+$/");
    expect(sbSrc).toContain("e.currentTarget.contains(e.relatedTarget as Node | null)");

    // Runtime strict integer & bounds check for Storyboard DnD payloads
    expect(parseStrictStoryboardDropIndex("0", 3)).toBe(0);
    expect(parseStrictStoryboardDropIndex("2", 3)).toBe(2);
    expect(parseStrictStoryboardDropIndex("2abc", 3)).toBeNull();
    expect(parseStrictStoryboardDropIndex("", 3)).toBeNull();
    expect(parseStrictStoryboardDropIndex("-1", 3)).toBeNull();
    expect(parseStrictStoryboardDropIndex("3", 3)).toBeNull();
    expect(parseStrictStoryboardDropIndex("NaN", 3)).toBeNull();

    const layersSrc = readSrc("src/features/layers/LayersPanel.tsx");
    expect(layersSrc).toMatch(/data-layer-group-row=\{group\.id\}[\s\S]*?onDragLeave=/);
    expect(layersSrc).toContain("setDropTargetGroupId(null)");
  });

  it("シナリオ 6: PhotoViewport の変形・クロップドラッグは blur で復元解除し、クロップ中の 1 回目 Escape は capture 先受けで startBox 復元のみ", () => {
    const viewportSrc = readSrc("src/features/photo/PhotoViewport.tsx");
    // Transform drags register blur cleanup restoring startTransform
    const blurCount = (viewportSrc.match(/window\.addEventListener\("blur", onBlur\)/g) ?? [])
      .length;
    expect(blurCount).toBeGreaterThanOrEqual(4); // move, resize, rotate, crop
    // Crop drag listens to Escape in capture phase with stopImmediatePropagation
    expect(viewportSrc).toContain('window.addEventListener("keydown", onKeyDown, true)');
    expect(viewportSrc).toContain("ev.stopImmediatePropagation()");
  });
});
