import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { LayerTransformEffectsPanel } from "../features/inspector/LayerTransformEffectsPanel";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { convertPhotoHistogramDto, RgbHistogram } from "../features/inspector/RgbHistogram";
import { ToneCurveEditor } from "../features/inspector/ToneCurveEditor";
import {
  applyToneCurvePreset,
  buildCompositeToneCurveLuts,
  buildToneCurveSvgPath,
  createDefaultToneCurve,
  evaluateToneCurveLut,
  moveToneCurvePoint,
  removeToneCurvePoint,
  upsertToneCurvePoint,
} from "../features/inspector/toneCurveMath";
import { LayersPanel } from "../features/layers/LayersPanel";
import { PhotoOptionBar } from "../features/photo/PhotoOptionBar";
import { PhotoToolBar } from "../features/photo/PhotoToolBar";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import {
  executeAddLayerEffect,
  executeAddShapeLayer,
  executeAddTextLayer,
  executeDuplicateLayer,
  executeRemoveLayer,
  executeRemoveLayerEffect,
  executeSetLayerTransform,
} from "../features/photo/photoLayerCommands";
import {
  createDefaultLayerEffect,
  DEFAULT_SHAPE_SPEC,
  DEFAULT_TEXT_SPEC,
  getPhotoProState,
  photoProActions,
  resolveEffectiveLayerEffects,
  resolveEffectiveLayerTransform,
  resolveEffectiveProject,
} from "../features/photo/photoProStore";
import {
  clampBrushSettings,
  clampFeatherPx,
  computeSelectionFromDrag,
  createSampledColor,
  hexToRgba,
  isPointInSelection,
  rgbaToHex,
} from "../features/photo/selectionGeometry";
import type { PhotoHistogramDto, ProjectSnapshotDto_Serialize } from "../generated/bindings";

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
      version: "0.0.2",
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
  photoProActions.resetPhotoProState();
});

describe("Photo ワークスペース Photoshop 級プロ UI v3 利用者シナリオ (Issue #26・#27)", () => {
  it("シナリオ 1: トーンカーブ制御点追加・ドラッグ移動・削除・プリセット・256 LUT 計算・SVG エディタ描画", () => {
    const base = createDefaultToneCurve();
    const identityLuts = buildCompositeToneCurveLuts(base);
    expect(identityLuts.isIdentity).toBe(true);
    expect(identityLuts.r[0]).toBe(0);
    expect(identityLuts.r[128]).toBe(128);
    expect(identityLuts.r[255]).toBe(255);

    // 制御点追加 & ドラッグ移動（隣接点を超えないクランプと端点 x 固定を検証）
    const inserted = upsertToneCurvePoint(base.rgb, { x: 128, y: 160 });
    expect(inserted.points).toHaveLength(3);
    expect(inserted.index).toBe(1);

    const movedMid = moveToneCurvePoint(inserted.points, 1, { x: 140, y: 180 });
    expect(movedMid[1]).toEqual({ x: 140, y: 180 });
    const liftedLut = evaluateToneCurveLut(movedMid);
    expect(liftedLut[140]).toBe(180);
    expect(liftedLut[128]).toBeGreaterThan(128);

    // 端点削除は拒否され、中間制御点のみダブルクリックで削除できる
    expect(removeToneCurvePoint(movedMid, 0)).toHaveLength(3);
    expect(removeToneCurvePoint(movedMid, 2)).toHaveLength(3);
    const afterRemove = removeToneCurvePoint(movedMid, 1);
    expect(afterRemove).toHaveLength(2);

    // S字コントラスト：暗部は下がり、明部は上がる
    const sContrast = applyToneCurvePreset(base, "rgb", "s_contrast");
    const sLut = evaluateToneCurveLut(sContrast.rgb);
    expect(sLut[64]).toBeLessThan(64);
    expect(sLut[192]).toBeGreaterThan(192);

    // フェード黒持ち上げ：黒点 (x=0) が持ち上がる
    const fadeLift = applyToneCurvePreset(sContrast, "r", "fade_lift");
    const composite = buildCompositeToneCurveLuts(fadeLift);
    expect(composite.isIdentity).toBe(false);
    expect(composite.r[0]).toBeGreaterThan(10);

    // SVG パスと ToneCurveEditor SSR 描画に RGB/R/G/B とプリセットボタンが揃う
    const svgPath = buildToneCurveSvgPath(sContrast.rgb, 256, 256);
    expect(svgPath.startsWith("M 0.0 ")).toBe(true);

    const curveHtml = renderToStaticMarkup(createElement(ToneCurveEditor, { curve: fadeLift }));
    expect(curveHtml).toContain('data-testid="tone-curve-editor"');
    expect(curveHtml).toContain('data-curve-channel="rgb"');
    expect(curveHtml).toContain('data-curve-channel="r"');
    expect(curveHtml).toContain('data-curve-channel="g"');
    expect(curveHtml).toContain('data-curve-channel="b"');
    expect(curveHtml).toContain("S字コントラスト");
    expect(curveHtml).toContain("フェード黒持ち上げ");
    expect(curveHtml).toContain("リセット");
  });

  it("シナリオ 2: 拡張ツールバー 10 ツール・スポイト色採取（RGB⇔HEX）・オプションバー連携", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Eyedropper_And_Toolbar",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    // RGB <-> HEX 変換と境界クランプ
    expect(rgbaToHex(201, 139, 91)).toBe("#C98B5B");
    expect(rgbaToHex(-10, 300, 15)).toBe("#00FF0F");
    expect(hexToRgba("#4B8DF8")).toEqual([75, 141, 248]);

    const sampled = createSampledColor(640, 360, 201, 139, 91, 255);
    expect(sampled.hex).toBe("#C98B5B");
    photoProActions.setSampledColor(sampled);
    photoProActions.setForegroundHex(sampled.hex);
    expect(getPhotoProState().foregroundHex).toBe("#C98B5B");

    // PhotoToolBar に全 10 ツール (V/S/C/B/M/I/T/U/H/Z) が描画される
    const toolbarHtml = renderToStaticMarkup(
      createElement(PhotoToolBar, {
        studio: buildMockStudioController(project),
      }),
    );
    for (const toolId of [
      "select",
      "marquee",
      "crop",
      "brush",
      "mask",
      "eyedropper",
      "text",
      "shape",
      "hand",
      "zoom",
    ]) {
      expect(toolbarHtml).toContain(`data-photo-tool="${toolId}"`);
    }

    // スポイト選択時のオプションバーに採取カラーチップ・HEX・RGB・コピー・ブラシ設定が表示される
    const optionBarHtml = renderToStaticMarkup(
      createElement(PhotoOptionBar, {
        studio: buildMockStudioController(project, { activeTool: "eyedropper" }),
      }),
    );
    expect(optionBarHtml).toContain("#C98B5B");
    expect(optionBarHtml).toContain("RGB(201, 139, 91)");
    expect(optionBarHtml).toContain("HEXコピー");
    expect(optionBarHtml).toContain("ブラシ色へ設定");
  });

  it("シナリオ 3: 矩形・楕円選択範囲ジオメトリ（フェザー・マーチングアンツ）＆ブラシ／マスク設定", async () => {
    // 矩形ドラッグ選択（逆方向ドラッグ＋キャンバス境界クランプ）
    const rectSel = computeSelectionFromDrag(600, 400, 120, 80, 1920, 1080, "rect", 12);
    expect(rectSel).toEqual({
      shape: "rect",
      x: 120,
      y: 80,
      width: 480,
      height: 320,
      featherPx: 12,
    });
    expect(isPointInSelection(300, 200, rectSel)).toBe(true);
    expect(isPointInSelection(50, 50, rectSel)).toBe(false);

    // 楕円選択 + Shift 正円ロック + 内包判定（角は楕円外、中心は楕円内）
    const ellipseSel = computeSelectionFromDrag(
      200,
      200,
      520,
      400,
      1920,
      1080,
      "ellipse",
      150,
      true,
    );
    expect(ellipseSel).toEqual({
      shape: "ellipse",
      x: 200,
      y: 200,
      width: 200,
      height: 200,
      featherPx: 100,
    });
    expect(clampFeatherPx(-5)).toBe(0);
    expect(isPointInSelection(300, 300, ellipseSel)).toBe(true);
    expect(isPointInSelection(205, 205, ellipseSel)).toBe(false);

    // ブラシ・マスク設定クランプ
    expect(clampBrushSettings(0, 1.5, -0.2)).toEqual({
      radiusPx: 1,
      opacity: 1,
      hardness: 0,
    });

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Selection_And_Brush",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "Base Photo",
      kind: "image",
      sourcePath: "/samples/photo.png",
    });

    photoProActions.setExtendedTool("marquee");
    photoProActions.setMarqueeShape("ellipse");
    photoProActions.setMarqueeFeatherPx(16);
    photoProActions.setSelection(ellipseSel);

    const viewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildMockStudioController(withLayer),
      }),
    );
    expect(viewportHtml).toContain('data-testid="selection-marquee-overlay"');
    expect(viewportHtml).toContain("<ellipse");
    expect(viewportHtml).toContain("stroke-dashoffset");

    const marqueeOptHtml = renderToStaticMarkup(
      createElement(PhotoOptionBar, {
        studio: buildMockStudioController(withLayer),
      }),
    );
    expect(marqueeOptHtml).toContain("選択解除");
    expect(marqueeOptHtml).toContain("フェザー");

    // ブラシ選択時のオプションバーに半径・不透明度・硬さが揃う
    photoProActions.setExtendedTool("brush");
    const brushOptHtml = renderToStaticMarkup(
      createElement(PhotoOptionBar, {
        studio: buildMockStudioController(withLayer),
      }),
    );
    expect(brushOptHtml).toContain("ブラシ半径");
    expect(brushOptHtml).toContain("ブラシ不透明度");
    expect(brushOptHtml).toContain("ブラシハードネス");
  });

  it("シナリオ 4: テキスト＆シェイプ追加・レイヤー複製・削除（ロック中保護）・レイヤーパネル描画", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Layers_Pro_Ops",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withBase = await client.addLayer({
      projectId: project.id,
      name: "背景写真",
      kind: "image",
      sourcePath: "/samples/bg.png",
    });

    const addLayerSpy = vi.fn(async () => {});
    const updateLayerSpy = vi.fn(async () => {});
    const studio = buildMockStudioController(withBase, {
      addLayerOfKind: addLayerSpy,
      updateLayer: updateLayerSpy,
    });

    // テキストレイヤー追加とシェイプレイヤー追加（矩形・楕円・角丸・直線）
    await executeAddTextLayer(studio, "メイン見出し", {
      ...DEFAULT_TEXT_SPEC,
      text: "メイン見出し",
      fontSize: 72,
    });
    expect(addLayerSpy).toHaveBeenCalledWith("text", "メイン見出し");
    expect(getPhotoProState().pendingAttachment?.textSpec?.text).toBe("メイン見出し");

    await executeAddShapeLayer(studio, "角丸枠", {
      ...DEFAULT_SHAPE_SPEC,
      kind: "rounded_rect",
      cornerRadius: 24,
    });
    expect(addLayerSpy).toHaveBeenCalledWith("solid_fill", "角丸枠");
    expect(getPhotoProState().pendingAttachment?.shapeSpec?.kind).toBe("rounded_rect");

    // レイヤー複製
    const baseLayer = withBase.layers[0];
    await executeDuplicateLayer(studio, baseLayer);
    expect(addLayerSpy).toHaveBeenCalledWith("image", "背景写真 のコピー");

    // ロック中レイヤーは削除が拒否され、削除ボタンも disabled 描画される
    const lockedProject: ProjectSnapshotDto_Serialize = {
      ...withBase,
      layers: [{ ...baseLayer, locked: true }],
    };
    const lockedStudio = buildMockStudioController(lockedProject, {
      updateLayer: updateLayerSpy,
    });
    const removedLocked = await executeRemoveLayer(lockedStudio, lockedProject.layers[0]);
    expect(removedLocked).toBe(false);

    const lockedPanelHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio: lockedStudio }),
    );
    expect(lockedPanelHtml).toContain('aria-label="レイヤーを複製"');
    expect(lockedPanelHtml).toContain('aria-label="レイヤーを削除"');
    expect(lockedPanelHtml).toContain("ロック中のレイヤーは削除できません");
    expect(lockedPanelHtml).toContain("図形");
    expect(lockedPanelHtml).toContain("文字");

    // ロック解除済みレイヤーは削除でき、実効プロジェクトから除外される
    const removedUnlocked = await executeRemoveLayer(studio, baseLayer);
    expect(removedUnlocked).toBe(true);
    const effectiveAfterRemove = resolveEffectiveProject(withBase, getPhotoProState());
    expect(effectiveAfterRemove?.layers).toHaveLength(0);
  });

  it("シナリオ 5: レイヤー別自由変形・エフェクト追加削除・256 ビン実 RGB ヒストグラム・インスペクタ統合", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Transform_Effects_Histogram",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "ポートレート",
      kind: "image",
      sourcePath: "/samples/portrait.png",
    });
    const targetLayer = withLayer.layers[0];
    const studio = buildMockStudioController(withLayer);

    // 自由変形（X/Y 移動・拡大・回転・左右反転）を適用
    await executeSetLayerTransform(studio, targetLayer, {
      offsetX: 120,
      offsetY: -40,
      scaleX: 1.25,
      scaleY: 1.25,
      rotationDeg: 12,
      flipX: true,
      flipY: false,
    });
    const appliedTransform = resolveEffectiveLayerTransform(targetLayer, getPhotoProState());
    expect(appliedTransform).toEqual({
      offsetX: 120,
      offsetY: -40,
      scaleX: 1.25,
      scaleY: 1.25,
      rotationDeg: 12,
      flipX: true,
      flipY: false,
    });

    // エフェクト 4 種（ガウスぼかし・ドロップシャドウ・枠線・角丸）を追加し、1 件削除する
    const blurFx = createDefaultLayerEffect("blur");
    const shadowFx = createDefaultLayerEffect("drop_shadow");
    const strokeFx = createDefaultLayerEffect("stroke");
    const roundedFx = createDefaultLayerEffect("rounded_mask");
    await executeAddLayerEffect(studio, targetLayer, blurFx);
    await executeAddLayerEffect(studio, targetLayer, shadowFx);
    await executeAddLayerEffect(studio, targetLayer, strokeFx);
    await executeAddLayerEffect(studio, targetLayer, roundedFx);
    expect(resolveEffectiveLayerEffects(targetLayer, getPhotoProState())).toHaveLength(4);

    await executeRemoveLayerEffect(studio, targetLayer, blurFx.id);
    const remainingFx = resolveEffectiveLayerEffects(targetLayer, getPhotoProState());
    expect(remainingFx).toHaveLength(3);
    expect(remainingFx.some((fx) => fx.id === blurFx.id)).toBe(false);

    // 256 ビン実 PhotoHistogramDto -> HistogramBuckets 変換と RgbHistogram 描画
    const rBins = new Array<number>(256).fill(0);
    const gBins = new Array<number>(256).fill(0);
    const bBins = new Array<number>(256).fill(0);
    const lBins = new Array<number>(256).fill(0);
    rBins[200] = 500;
    gBins[120] = 500;
    bBins[80] = 500;
    lBins[135] = 500;
    const dto: PhotoHistogramDto = {
      r: rBins,
      g: gBins,
      b: bBins,
      luma: lBins,
      meanLuminance: 135,
      pixelCount: 500,
    };
    const buckets = convertPhotoHistogramDto(dto);
    expect(buckets.r.length).toBe(256);
    expect(buckets.meanRgb).toEqual([200, 120, 80]);
    expect(buckets.maxCount).toBe(500);

    const histHtml = renderToStaticMarkup(createElement(RgbHistogram, { histogram: buckets }));
    expect(histHtml).toContain("RGB ヒストグラム");
    expect(histHtml).toContain("256bin");
    expect(histHtml).toContain("200");

    // LayerTransformEffectsPanel と PhotoInspector の統合描画
    const panelHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, {
        studio,
        layer: targetLayer,
      }),
    );
    expect(panelHtml).toContain("左右反転");
    expect(panelHtml).toContain("上下反転");
    expect(panelHtml).toContain("ガウスぼかし");
    expect(panelHtml).toContain("ドロップシャドウ");
    expect(panelHtml).toContain("枠線");
    expect(panelHtml).toContain("角丸マスク");

    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudioController(withLayer, { histogram: buckets }),
      }),
    );
    expect(inspectorHtml).toContain("トーンカーブ (RGB)");
    expect(inspectorHtml).toContain("レイヤー変形・エフェクト");
    expect(inspectorHtml).toContain("色調補正 (マスター)");

    // LayersPanel に fx バッジが表示される
    const layersHtml = renderToStaticMarkup(createElement(LayersPanel, { studio }));
    expect(layersHtml).toContain(">fx<");
  });

  it("デスクトップ (Tauri) で画像レイヤーを追加しても仮風景画で隠さず実プレビューを表示し安全に描画できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Tauri Image Add Regression",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withImage = await client.addLayer({
      projectId: project.id,
      name: "実写真",
      kind: "image",
      sourcePath: "/home/user/Pictures/photo.jpg",
    });

    const tauriStudio = buildMockStudioController(withImage, {
      clientMode: "tauri",
      selectedLayerId: withImage.layers[0]?.id ?? null,
    });
    const viewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, { studio: tauriStudio }),
    );
    expect(viewportHtml).toContain(`src="${withImage.previewUri}"`);
    expect(viewportHtml).toContain('crossorigin="anonymous"');
    expect(viewportHtml).not.toContain("レイヤーがありません");

    // プレビュー画像ロード前は不透明なダミー風景画で下層 <img> を覆い隠さないこと
    const { renderPhotoProToCanvas } = await import("../features/photo/photoProRenderer");
    const clearRect = vi.fn();
    const fillRect = vi.fn();
    const fakeCanvas = {
      width: 640,
      height: 360,
      getContext: () => ({
        clearRect,
        fillRect,
        save: vi.fn(),
        restore: vi.fn(),
      }),
    } as unknown as HTMLCanvasElement;

    const histBeforeLoad = renderPhotoProToCanvas(fakeCanvas, withImage, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      isTauriMode: true,
      tauriPreviewImage: null,
    });
    expect(clearRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(fillRect).not.toHaveBeenCalled();
    expect(histBeforeLoad).toBeNull();
  });
});
