import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoOptionBar } from "../features/photo/PhotoOptionBar";
import { PhotoToolBar } from "../features/photo/PhotoToolBar";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import { executeSetLayerTransform } from "../features/photo/photoLayerCommands";
import {
  DEFAULT_LAYER_TRANSFORM,
  DEFAULT_SHAPE_SPEC,
  getPhotoProState,
  photoProActions,
  resolveEffectiveLayerTransform,
} from "../features/photo/photoProStore";
import {
  computeBrushCursorDiameterPx,
  computeLayerBoundingBox,
  computeLayerResizeTransform,
  computeLayerRotationTransform,
  createResetLayerTransform,
  estimateLayerBaseExtent,
  executeClearSelection,
  executeInvertSelection,
  getSelectionInverted,
  isDefaultLayerTransform,
  MAX_TRANSFORM_SCALE,
  MIN_TRANSFORM_SCALE,
  resolvePhotoCanvasShortcut,
  setSelectionInverted,
  snapLayerTranslationWithGuides,
  stepBrushRadius,
} from "../features/photo/photoTransformHandles";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.6",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
    workspace: "photo",
    density: "desktop",
    viewportWidth: 1920,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    projectFilePath: project.filePath ?? null,
    syncStatus: {
      mcpReady: true,
      cliReady: true,
      liveSyncEnabled: true,
      connectedProjectId: project.id,
      lastRevision: project.revision,
      recentEventCount: 0,
    },
    syncEvents: [],
    exportModalOpen: false,
    setExportModalOpen: noop,
    lastExportSummary: null,
    activeTool: "select",
    setActiveTool: noop,
    zoom: 1,
    setZoom: noop,
    fitMode: true,
    setFitMode: noop,
    zoomIn: noop,
    zoomOut: noop,
    zoomFit: noop,
    zoomActual: noop,
    showSafeGuides: false,
    setShowSafeGuides: noop,
    showRulers: true,
    setShowRulers: noop,
    compareBefore: false,
    setCompareBefore: noop,
    docksHidden: false,
    setDocksHidden: noop,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: noop,
    histogram: null,
    setHistogram: noop,
    cursorInfo: null,
    setCursorInfo: noop,
    loadedImages: new Map(),
    timelineTool: "select",
    setTimelineTool: noop,
    snapEnabled: true,
    setSnapEnabled: noop,
    playheadMs: 0,
    setPlayheadMs: noop,
    isPlaying: false,
    setIsPlaying: noop,
    togglePlayback: noop,
    stepFrames: noop,
    loopPlayback: true,
    setLoopPlayback: noop,
    timelineZoom: 1,
    setTimelineZoom: noop,
    monitorAspectId: "landscape_16_9",
    setMonitorAspectId: noop,
    previewScale: "half",
    setPreviewScale: noop,
    selectedTrackId: null,
    selectedClipId: null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: [],
    mediaPool: [],
    mediaThumbUrls: new Map(),
    compactDrawer: "inspector",
    setCompactDrawer: noop,
    createNewProject: asyncNoop,
    openProject: asyncNoop,
    openExistingProject: asyncNoop,
    saveProject: asyncNoop,
    saveProjectAs: asyncNoop,
    saveCurrentProject: asyncNoop,
    switchWorkspace: asyncNoop,
    addMediaAssetsViaDialog: asyncNoop,
    addMediaAssetsFromPaths: asyncNoop,
    addMediaAssetsFromFiles: asyncNoop,
    removeMediaAsset: asyncNoop,
    addImageFromFile: asyncNoop,
    addImageViaDialog: asyncNoop,
    addLayerOfKind: asyncNoop,
    importPsdViaDialog: asyncNoop,
    importPsdFromFile: asyncNoop,
    updateLayer: asyncNoop,
    moveLayerOrder: asyncNoop,
    applyMasterAdjustment: asyncNoop,
    applyCrop: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
    exportPhotoImage: async () => null,
    addMediaItemToTimeline: asyncNoop,
    appendMediaClipsToTimeline: asyncNoop,
    addTrack: asyncNoop,
    toggleTrackMute: noop,
    toggleTrackSolo: noop,
    toggleTrackVisible: asyncNoop,
    moveTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    splitTimelineClip: asyncNoop,
    splitClipAtPlayhead: asyncNoop,
    removeTimelineClip: asyncNoop,
    removeSelectedTimelineClip: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    setSelectedClipTransition: asyncNoop,
    upsertClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    addClipEffect: asyncNoop,
    removeClipEffect: asyncNoop,
    upsertDuckingRule: asyncNoop,
    setAudioMixPreset: asyncNoop,
    upsertSubtitleCue: asyncNoop,
    removeSubtitleCue: asyncNoop,
    importSubtitlesSrt: asyncNoop,
    exportSubtitlesSrt: async () => null,
    exportTimelineVideo: async () => null,
    ...overrides,
  };
}

afterEach(() => {
  setSelectionInverted(false);
  photoProActions.resetPhotoProState();
});

describe("Photo 画面 Photoshop 級直接編集 UX 利用者シナリオ (Issue #26・#27)", () => {
  it("シナリオ 1: レイヤー直接ドラッグ移動・キャンバス中央/端スマートガイド吸着・Shift軸固定・確定反映", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Direct_Move_And_Smart_Guides",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "バッジ図形",
      kind: "solid_fill",
      sourcePath: null,
    });
    const shapeLayer = {
      ...withLayer.layers[0],
      shapeSpec: { ...DEFAULT_SHAPE_SPEC },
    };
    const baseExtent = estimateLayerBaseExtent(shapeLayer, 1920, 1080);
    expect(baseExtent).toEqual({ width: 691, height: 389 });

    // オフセット位置からキャンバス中央付近へドラッグ -> 中央 X / Y へ吸着し青スマートガイドが2本出現
    const offCenter = { ...DEFAULT_LAYER_TRANSFORM, offsetX: 120, offsetY: -80 };
    const snappedCenter = snapLayerTranslationWithGuides(
      baseExtent,
      offCenter,
      -116,
      75,
      1920,
      1080,
      { snapEnabled: true, thresholdDocPx: 8 },
    );
    expect(snappedCenter.transform.offsetX).toBe(0);
    expect(snappedCenter.transform.offsetY).toBe(0);
    expect(snappedCenter.guides).toEqual([
      { axis: "vertical", positionDoc: 960, label: "中央 X" },
      { axis: "horizontal", positionDoc: 540, label: "中央 Y" },
    ]);

    // 左端・上端付近へドラッグ -> キャンバス端 (0, 0) へぴったり吸着
    const nearLeftTopDeltaX = -(960 - baseExtent.width / 2) + 4;
    const nearLeftTopDeltaY = -(540 - baseExtent.height / 2) + 5;
    const snappedEdges = snapLayerTranslationWithGuides(
      baseExtent,
      DEFAULT_LAYER_TRANSFORM,
      nearLeftTopDeltaX,
      nearLeftTopDeltaY,
      1920,
      1080,
      { snapEnabled: true, thresholdDocPx: 8 },
    );
    const snappedBox = computeLayerBoundingBox(baseExtent, snappedEdges.transform, 1920, 1080);
    expect(Math.abs(snappedBox.aabb.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(snappedBox.aabb.top)).toBeLessThanOrEqual(1);
    expect(snappedEdges.guides.map((g) => g.label)).toEqual(["左端", "上端"]);

    // Shift 軸固定移動: 横移動が大きいときは Y 変化を 0 に固定
    const axisLocked = snapLayerTranslationWithGuides(
      baseExtent,
      DEFAULT_LAYER_TRANSFORM,
      180,
      24,
      1920,
      1080,
      { snapEnabled: false, lockAxis: true },
    );
    expect(axisLocked.transform.offsetX).toBe(180);
    expect(axisLocked.transform.offsetY).toBe(0);
    expect(axisLocked.guides).toHaveLength(0);

    // 確定時に executeSetLayerTransform 経由でストア反映され、OptionBar へ即時表示される
    const studio = buildMockStudioController({ ...withLayer, layers: [shapeLayer] });
    await executeSetLayerTransform(studio, shapeLayer, axisLocked.transform);
    expect(resolveEffectiveLayerTransform(shapeLayer, getPhotoProState()).offsetX).toBe(180);

    const optHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(optHtml).toContain("X:180 Y:0");
    expect(optHtml).toContain('data-testid="quick-reset-transform-button"');
    expect(optHtml).not.toContain(
      'data-testid="quick-reset-transform-button" aria-label="自由変形をリセット" disabled',
    );
  });

  it("シナリオ 2: 8方向リサイズ（反対辺固定・Shift 縦横比固定・端吸着・回転中ローカル軸・上下限クランプ）", () => {
    const baseExtent = { width: 800, height: 400 };
    const start = { ...DEFAULT_LAYER_TRANSFORM, scaleX: 1, scaleY: 1 };

    // 右辺 (e) を +200px ドラッグ -> 左辺が固定され、幅が 1000px・中心が +100px 移動する
    const resizedEast = computeLayerResizeTransform(baseExtent, start, "e", 200, 40, 1920, 1080, {
      preserveAspect: false,
      snapEnabled: false,
    });
    expect(resizedEast.transform.scaleX).toBe(1.25);
    expect(resizedEast.transform.scaleY).toBe(1);
    expect(resizedEast.transform.offsetX).toBe(100);
    expect(resizedEast.transform.offsetY).toBe(0);
    const eastBox = computeLayerBoundingBox(baseExtent, resizedEast.transform, 1920, 1080);
    expect(eastBox.left).toBe(560); // 元の左辺 960 - 400 = 560 が維持される
    expect(eastBox.right).toBe(1560);

    // 右下角 (se) を Shift (preserveAspect=true) でドラッグ -> 縦横比を厳密に維持
    const startNonSquare = { ...DEFAULT_LAYER_TRANSFORM, scaleX: 1, scaleY: 0.5 };
    const lockedCorner = computeLayerResizeTransform(
      baseExtent,
      startNonSquare,
      "se",
      400,
      10,
      1920,
      1080,
      { preserveAspect: true, snapEnabled: false },
    );
    expect(lockedCorner.transform.scaleX).toBe(1.5);
    expect(lockedCorner.transform.scaleY).toBe(0.75);

    // 極端な縮小・拡大でも MIN_TRANSFORM_SCALE〜MAX_TRANSFORM_SCALE 内にクランプされ比率維持
    const clampedTiny = computeLayerResizeTransform(
      baseExtent,
      start,
      "se",
      -5000,
      -5000,
      1920,
      1080,
      { preserveAspect: true, snapEnabled: false },
    );
    expect(clampedTiny.transform.scaleX).toBe(MIN_TRANSFORM_SCALE);
    expect(clampedTiny.transform.scaleY).toBe(MIN_TRANSFORM_SCALE);

    const clampedHuge = computeLayerResizeTransform(
      baseExtent,
      start,
      "se",
      20000,
      20000,
      1920,
      1080,
      { preserveAspect: true, snapEnabled: false },
    );
    expect(clampedHuge.transform.scaleX).toBe(MAX_TRANSFORM_SCALE);
    expect(clampedHuge.transform.scaleY).toBe(MAX_TRANSFORM_SCALE);

    // 右辺をキャンバス右端 (1920) 付近まで引き伸ばすとスマートガイドで吸着
    const snappedRightEdge = computeLayerResizeTransform(
      baseExtent,
      start,
      "e",
      556, // 元の右端 1360 + 556 = 1916 (1920 まで 4px)
      0,
      1920,
      1080,
      { preserveAspect: false, snapEnabled: true, thresholdDocPx: 8 },
    );
    const snappedRightBox = computeLayerBoundingBox(
      baseExtent,
      snappedRightEdge.transform,
      1920,
      1080,
    );
    expect(Math.abs(snappedRightBox.right - 1920)).toBeLessThanOrEqual(1);
    expect(snappedRightEdge.guides).toEqual([
      { axis: "vertical", positionDoc: 1920, label: "右端" },
    ]);

    // 90° 回転済みレイヤーで右辺 (e) を画面下方向へドラッグ -> ローカル X 軸方向に正しく拡大
    const rotatedStart = { ...DEFAULT_LAYER_TRANSFORM, rotationDeg: 90 };
    const rotatedResize = computeLayerResizeTransform(
      baseExtent,
      rotatedStart,
      "e",
      0,
      200,
      1920,
      1080,
      { preserveAspect: false, snapEnabled: false },
    );
    expect(rotatedResize.transform.scaleX).toBe(1.25);
    expect(rotatedResize.transform.offsetY).toBe(100);
    expect(rotatedResize.transform.offsetX).toBe(0);
  });

  it("シナリオ 3: 回転ハンドルドラッグ・Shift 15° スナップ・自由変形クイックリセット", async () => {
    const center = { x: 960, y: 540 };
    const startHandle = { x: 960, y: 340 }; // 真上 (-90°)

    // 自由回転: 真上から約 23° 時計回り
    const angle23Rad = ((23 - 90) * Math.PI) / 180;
    const pointer23 = {
      x: center.x + Math.cos(angle23Rad) * 200,
      y: center.y + Math.sin(angle23Rad) * 200,
    };
    const freeRotated = computeLayerRotationTransform(
      center,
      startHandle,
      pointer23,
      DEFAULT_LAYER_TRANSFORM,
      { snapTo15Deg: false },
    );
    expect(freeRotated.rotationDeg).toBe(23);

    // Shift 併用で 15° スナップ (23° -> 30°, 39° -> 45°)
    const snapped30 = computeLayerRotationTransform(
      center,
      startHandle,
      pointer23,
      DEFAULT_LAYER_TRANSFORM,
      { snapTo15Deg: true },
    );
    expect(snapped30.rotationDeg).toBe(30);

    const angle39Rad = ((39 - 90) * Math.PI) / 180;
    const pointer39 = {
      x: center.x + Math.cos(angle39Rad) * 200,
      y: center.y + Math.sin(angle39Rad) * 200,
    };
    const snapped45 = computeLayerRotationTransform(
      center,
      startHandle,
      pointer39,
      DEFAULT_LAYER_TRANSFORM,
      { snapTo15Deg: true },
    );
    expect(snapped45.rotationDeg).toBe(45);

    // クイックリセットで初期変形へ戻る
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Rotate_And_Reset",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "メイン画像",
      kind: "image",
      sourcePath: "/samples/hero.png",
    });
    const studio = buildMockStudioController(withLayer);
    await executeSetLayerTransform(studio, withLayer.layers[0], snapped45);
    expect(
      isDefaultLayerTransform(
        resolveEffectiveLayerTransform(withLayer.layers[0], getPhotoProState()),
      ),
    ).toBe(false);

    await executeSetLayerTransform(studio, withLayer.layers[0], createResetLayerTransform());
    expect(
      isDefaultLayerTransform(
        resolveEffectiveLayerTransform(withLayer.layers[0], getPhotoProState()),
      ),
    ).toBe(true);
  });

  it("シナリオ 4: ブラシ実サイズ円カーソル・[ / ] 半径即時増減・Cmd/Ctrl+D 選択解除・Cmd/Ctrl+Shift+I 選択反転", async () => {
    // ズーム倍率に応じた実サイズ円カーソル直径計算
    expect(computeBrushCursorDiameterPx(24, 960, 1920)).toBe(24);
    expect(computeBrushCursorDiameterPx(24, 1920, 1920)).toBe(48);
    expect(computeBrushCursorDiameterPx(1, 200, 1920)).toBe(4); // 最小視認サイズ 4px

    // [ / ] キーでブラシ半径を即時増減 (通常 4px / Shift 12px)
    expect(stepBrushRadius(24, "decrease")).toBe(20);
    expect(stepBrushRadius(24, "increase")).toBe(28);
    expect(stepBrushRadius(24, "increase", true)).toBe(36);
    expect(stepBrushRadius(2, "decrease")).toBe(1);
    expect(stepBrushRadius(198, "increase")).toBe(200);

    // キーボードショートカットディスパッチ検証
    expect(resolvePhotoCanvasShortcut({ key: "[" }, 24)).toEqual({
      type: "brush_decrease",
      radiusPx: 20,
    });
    expect(resolvePhotoCanvasShortcut({ key: "]" }, 24)).toEqual({
      type: "brush_increase",
      radiusPx: 28,
    });
    expect(resolvePhotoCanvasShortcut({ key: "d", metaKey: true }, 24)).toEqual({
      type: "selection_clear",
    });
    expect(resolvePhotoCanvasShortcut({ key: "D", ctrlKey: true }, 24)).toEqual({
      type: "selection_clear",
    });
    expect(resolvePhotoCanvasShortcut({ key: "I", metaKey: true, shiftKey: true }, 24)).toEqual({
      type: "selection_invert",
    });
    expect(resolvePhotoCanvasShortcut({ key: "i", ctrlKey: true, shiftKey: true }, 24)).toEqual({
      type: "selection_invert",
    });

    // 選択範囲の反転と解除
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Selection_Invert_And_Clear",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "被写体",
      kind: "image",
      sourcePath: "/samples/subject.png",
    });
    const studio = buildMockStudioController(withLayer);

    // 選択なし状態で反転実行 -> キャンバス全体を選択
    const fullResult = await executeInvertSelection(studio, 1920, 1080);
    expect(fullResult.selection).toEqual({
      shape: "rect",
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      featherPx: 0,
    });
    expect(fullResult.inverted).toBe(false);

    // 矩形選択を反転 -> 反転フラグが true になり、再反転で false に戻る
    photoProActions.setSelection({
      shape: "rect",
      x: 300,
      y: 200,
      width: 640,
      height: 480,
      featherPx: 8,
    });
    const inverted = await executeInvertSelection(studio, 1920, 1080);
    expect(inverted.inverted).toBe(true);
    expect(getSelectionInverted()).toBe(true);

    // Cmd/Ctrl+D (選択解除) で選択範囲と反転状態が同時にクリアされる
    await executeClearSelection(studio);
    expect(getPhotoProState().selection).toBeNull();
    expect(getSelectionInverted()).toBe(false);
  });

  it("シナリオ 5: PhotoViewport / PhotoOptionBar / PhotoToolBar 実描画検証（8方向ハンドル・回転・反転選択・ブラシサイズ・Tauri保護）", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Photo_Canvas_Pro_UX_Render",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "被写体レイヤー",
      kind: "image",
      sourcePath: "/samples/portrait.png",
    });
    const studio = buildMockStudioController(withLayer);

    // 1. 選択ツール時の PhotoViewport にバウンディングボックス・8方向リサイズハンドル・回転ハンドルが実描画される
    const selectViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(selectViewportHtml).toContain('data-testid="layer-transform-overlay"');
    expect(selectViewportHtml).toContain('data-testid="layer-transform-box"');
    for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w", "rotate"]) {
      expect(selectViewportHtml).toContain(`data-transform-handle="${handle}"`);
    }

    // ロック済みレイヤーでは誤操作防止のため変形ハンドルを描画しない
    const lockedProject: ProjectSnapshotDto_Serialize = {
      ...withLayer,
      layers: [{ ...withLayer.layers[0], locked: true }],
    };
    const lockedViewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildMockStudioController(lockedProject),
      }),
    );
    expect(lockedViewportHtml).toContain('data-layer-locked="true"');
    expect(lockedViewportHtml).not.toContain('data-transform-handle="rotate"');

    // 2. 反転選択時の SVG オーバーレイと OptionBar の反転・解除ボタン
    photoProActions.setExtendedTool("marquee");
    photoProActions.setSelection({
      shape: "rect",
      x: 200,
      y: 150,
      width: 500,
      height: 360,
      featherPx: 6,
    });
    await executeInvertSelection(studio, 1920, 1080);

    const invertedViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(invertedViewportHtml).toContain('data-selection-inverted="true"');
    expect(invertedViewportHtml).toContain('fill-rule="evenodd"');

    const marqueeOptionHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(marqueeOptionHtml).toContain('data-testid="invert-selection-button"');
    expect(marqueeOptionHtml).toContain('data-testid="clear-selection-button"');
    expect(marqueeOptionHtml).toContain("反転中");
    expect(marqueeOptionHtml).toContain("選択解除");

    // 3. ブラシツール選択時の実サイズ直径属性と OptionBar の [ / ] ヒント・ToolBar ツールチップ
    photoProActions.setExtendedTool("brush");
    photoProActions.setBrushSettings({ radiusPx: 40 });
    const brushViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(brushViewportHtml).toContain("data-brush-cursor-diameter=");

    const brushOptionHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(brushOptionHtml).toContain('data-testid="brush-size-shortcut-hint"');
    expect(brushOptionHtml).toContain("[ / ]");

    const toolBarHtml = renderToStaticMarkup(createElement(PhotoToolBar, { studio }));
    expect(toolBarHtml).toContain("Shift縦横比固定");
    expect(toolBarHtml).toContain("Cmd/Ctrl+D");
    expect(toolBarHtml).toContain("[ / ] キーでブラシサイズ即時変更");

    // 4. Tauri 実プレビュー優先表示が自由変形オーバーレイ追加後も壊れていないこと
    photoProActions.setExtendedTool(null);
    const tauriHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildMockStudioController(withLayer, { clientMode: "tauri" }),
      }),
    );
    expect(tauriHtml).toContain(`src="${withLayer.previewUri}"`);
    expect(tauriHtml).toContain('data-testid="layer-transform-overlay"');
  });
});
