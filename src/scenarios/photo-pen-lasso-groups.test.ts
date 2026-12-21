import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { LayersPanel } from "../features/layers/LayersPanel";
import {
  findLayerGroup,
  getProjectLayerGroupState,
  isLayerClippedToBelow,
  isLayerEffectivelyVisible,
  layerGroupActions,
  resolveClippingBaseLayerId,
} from "../features/layers/layerGroupStore";
import {
  DEFAULT_SHAPE_SPEC,
  DEFAULT_TEXT_SPEC,
  photoProActions,
} from "../features/photo/photoProStore";
import {
  addAnchorToPath,
  applyAlphaMaskToRgba,
  applyClippingMaskComposite,
  createFreehandLassoSelection,
  createPolygonalLassoSelection,
  createSmoothAnchor,
  createVectorPenPath,
  flattenVectorPenPath,
  isPointInPolygon,
  moveAnchorInPath,
  type Point2D,
  polygonToSvgD,
  rasterizePathSelectionMask,
  simplifyPolylineRdp,
  toggleVectorPathClosed,
  vectorPenPathToSvgD,
} from "../features/photo/vectorPathMath";
import type { LayerDto_Serialize, ProjectSnapshotDto_Serialize } from "../generated/bindings";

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
      version: "0.0.8",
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

function createSolidRgba(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const idx = i * 4;
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = a;
  }
  return buf;
}

afterEach(() => {
  layerGroupActions.resetLayerGroupStore();
  photoProActions.resetPhotoProState();
});

describe("Issue #127: ベクターペン曲線パス・自由/多角形なげなわ選択・レイヤーグループ階層・クリッピングマスク 利用者シナリオ", () => {
  it("シナリオ 1: ベクターペン 3 次ベジェ閉曲線パスから選択マスクを生成し、内部は不透明・外部は透明・境界はフェザー補間される", () => {
    // 100x100 キャンバス中央 (50, 50) に半径 30px の 4 アンカー 3 次ベジェ円形パスを作成
    const cx = 50;
    const cy = 50;
    const r = 30;
    const kappa = r * 0.55228475;

    let path = createVectorPenPath([], { id: "cutout_circle", closed: false });
    path = addAnchorToPath(path, createSmoothAnchor(cx, cy - r, kappa, 0, "top"));
    path = addAnchorToPath(path, createSmoothAnchor(cx + r, cy, 0, kappa, "right"));
    path = addAnchorToPath(path, createSmoothAnchor(cx, cy + r, -kappa, 0, "bottom"));
    path = addAnchorToPath(path, createSmoothAnchor(cx - r, cy, 0, -kappa, "left"));

    // 開パス状態では SVG に Z が入らず、閉曲線トグル後に Z が付与される
    const openSvg = vectorPenPathToSvgD(path);
    expect(openSvg).toContain("M 50 20");
    expect(openSvg).toContain("C ");
    expect(openSvg.endsWith("Z")).toBe(false);

    const closedPath = toggleVectorPathClosed(path, true);
    expect(closedPath.closed).toBe(true);
    const closedSvg = vectorPenPathToSvgD(closedPath);
    expect(closedSvg.endsWith("Z")).toBe(true);

    // 適応細分化により 4 アンカーから滑らかな曲線ポリラインへ展開される
    const polyline = flattenVectorPenPath(closedPath, 0.35);
    expect(polyline.length).toBeGreaterThan(24);
    expect(isPointInPolygon(50, 50, polyline, "nonzero")).toBe(true);
    expect(isPointInPolygon(50, 50, polyline, "evenodd")).toBe(true);
    expect(isPointInPolygon(5, 5, polyline, "nonzero")).toBe(false);
    expect(isPointInPolygon(95, 95, polyline, "evenodd")).toBe(false);

    // エッジフェザー 5px 付き選択マスクを生成
    const width = 100;
    const height = 100;
    const featheredMask = rasterizePathSelectionMask(closedPath, width, height, {
      featherPx: 5,
      fillRule: "nonzero",
      flatnessTolerance: 0.35,
    });
    expect(featheredMask).toBeInstanceOf(Uint8Array);
    expect(featheredMask.length).toBe(width * height);

    // 曲線内部（中心付近）は完全に不透明 (255)
    expect(featheredMask[50 * width + 50]).toBe(255);
    expect(featheredMask[45 * width + 55]).toBe(255);

    // 曲線外部（四隅）は完全に透明 (0)
    expect(featheredMask[4 * width + 4]).toBe(0);
    expect(featheredMask[95 * width + 95]).toBe(0);
    expect(featheredMask[5 * width + 95]).toBe(0);

    // 境界上 (x = 80, y = 50 は円の右端) と近傍はフェザー補間 (0 < alpha < 255) され、外へ向かって単調減少する
    const innerNearEdge = featheredMask[50 * width + 77];
    const onEdge = featheredMask[50 * width + 80];
    const outerNearEdge = featheredMask[50 * width + 82];
    expect(onEdge).toBeGreaterThan(0);
    expect(onEdge).toBeLessThan(255);
    expect(innerNearEdge).toBeGreaterThan(onEdge);
    expect(onEdge).toBeGreaterThan(outerNearEdge);
    expect(outerNearEdge).toBeGreaterThan(0);

    // 後からアンカー点を移動すると形状が追従してマスク領域も変化する
    const shiftedPath = moveAnchorInPath(closedPath, "right", 10, 0);
    const shiftedMask = rasterizePathSelectionMask(shiftedPath, width, height, { featherPx: 0 });
    expect(shiftedMask[50 * width + 86]).toBe(255);
    expect(
      rasterizePathSelectionMask(closedPath, width, height, { featherPx: 0 })[50 * width + 86],
    ).toBe(0);
  });

  it("シナリオ 2: 自由・多角形なげなわ選択からマスクを生成し、クリッピングマスク合成で下位図形の外側ピクセルが完全に型抜きされる", () => {
    const width = 120;
    const height = 120;

    // 1. 自由なげなわ：手ブレを含む高密度な円周ストロークを RDP 簡略化して選択領域化
    const rawFreehand: Point2D[] = [];
    const sampleCount = 120;
    for (let i = 0; i <= sampleCount; i += 1) {
      const angle = (i / sampleCount) * Math.PI * 2;
      const jitter = i % 2 === 0 ? 0.35 : -0.35;
      rawFreehand.push({
        x: 60 + (32 + jitter) * Math.cos(angle),
        y: 60 + (32 + jitter) * Math.sin(angle),
      });
    }
    const simplified = simplifyPolylineRdp(rawFreehand, 1.5);
    expect(simplified.length).toBeLessThan(rawFreehand.length);
    expect(simplified.length).toBeGreaterThanOrEqual(8);

    const freehandLasso = createFreehandLassoSelection(rawFreehand, {
      simplifyEpsilonPx: 1.5,
      featherPx: 0,
    });
    expect(freehandLasso.closed).toBe(true);
    expect(polygonToSvgD(freehandLasso.points)).toContain("M ");

    const freehandMask = rasterizePathSelectionMask(freehandLasso, width, height);
    expect(freehandMask[60 * width + 60]).toBe(255);
    expect(freehandMask[8 * width + 8]).toBe(0);

    // 2. 多角形なげなわ：凹み（ノッチ）のある L 字ポリゴンを選択し、凹み外側が正確に抜けること
    const lShapeVertices: Point2D[] = [
      { x: 20, y: 20 },
      { x: 55, y: 20 },
      { x: 55, y: 65 },
      { x: 100, y: 65 },
      { x: 100, y: 100 },
      { x: 20, y: 100 },
    ];
    const polyLasso = createPolygonalLassoSelection(lShapeVertices, {
      featherPx: 0,
      fillRule: "evenodd",
    });
    const polyMask = rasterizePathSelectionMask(polyLasso, width, height);

    // L 字の縦棒・横棒内部は不透明 (255)、右上の凹み領域 (80, 40) と外側 (10, 10) は透明 (0)
    expect(polyMask[40 * width + 35]).toBe(255);
    expect(polyMask[85 * width + 80]).toBe(255);
    expect(polyMask[40 * width + 80]).toBe(0);
    expect(polyMask[10 * width + 10]).toBe(0);

    // 3. 下位レイヤー（L 字型に抜かれた青シェイプ）へ上位レイヤー（全面赤写真）をクリッピングマスク合成
    const solidBlueBase = createSolidRgba(width, height, 30, 120, 240, 255);
    const cutoutBase = applyAlphaMaskToRgba(solidBlueBase, polyMask, width, height);
    const fullRedPhoto = createSolidRgba(width, height, 240, 60, 40, 255);

    const clippedComposite = applyClippingMaskComposite(cutoutBase, fullRedPhoto, width, height);

    // 下位図形の外側の全ピクセル（凹み領域含む）が完全に型抜き（alpha === 0）される
    let outsidePixelCount = 0;
    let insidePixelCount = 0;
    for (let i = 0; i < width * height; i += 1) {
      const idx = i * 4;
      if (polyMask[i] === 0) {
        outsidePixelCount += 1;
        expect(clippedComposite[idx + 3]).toBe(0);
        expect(clippedComposite[idx]).toBe(0);
        expect(clippedComposite[idx + 1]).toBe(0);
        expect(clippedComposite[idx + 2]).toBe(0);
      } else {
        insidePixelCount += 1;
        expect(clippedComposite[idx + 3]).toBe(255);
        expect(clippedComposite[idx]).toBe(240);
        expect(clippedComposite[idx + 1]).toBe(60);
        expect(clippedComposite[idx + 2]).toBe(40);
      }
    }
    expect(outsidePixelCount).toBeGreaterThan(0);
    expect(insidePixelCount).toBeGreaterThan(0);

    // 半透明の上位レイヤーを合成すると下位シェイプと混色しつつ、外側は一切はみ出さない
    const halfOpaqueComposite = applyClippingMaskComposite(
      cutoutBase,
      fullRedPhoto,
      width,
      height,
      {
        upperOpacity: 0.5,
        preserveBase: true,
      },
    );
    const insideIdx = (40 * width + 35) * 4;
    const notchIdx = (40 * width + 80) * 4;
    expect(halfOpaqueComposite[insideIdx]).toBe(135); // (240 + 30) / 2
    expect(halfOpaqueComposite[insideIdx + 3]).toBe(255);
    expect(halfOpaqueComposite[notchIdx + 3]).toBe(0);
  });

  it("シナリオ 3: レイヤーグループ作成・レイヤー所属・折りたたみ・一括表示切替・クリッピングマスク切替が LayersPanel に反映される", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Banner_Groups_And_Clipping",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });

    const bgLayer: LayerDto_Serialize = {
      id: "layer_bg",
      name: "背景グラデーション",
      kind: "solid_fill",
      visible: true,
      opacity: 1,
      blendMode: "normal",
      sourcePath: null,
      adjustment: baseProject.masterAdjustment,
      locked: false,
    };
    const shapeMaskBaseLayer: LayerDto_Serialize = {
      id: "layer_hero_shape",
      name: "型抜きベース図形",
      kind: "solid_fill",
      visible: true,
      opacity: 1,
      blendMode: "normal",
      sourcePath: null,
      adjustment: baseProject.masterAdjustment,
      locked: false,
      shapeSpec: { ...DEFAULT_SHAPE_SPEC, kind: "ellipse", fillHex: "#38ADC4" },
    };
    const photoClippedLayer: LayerDto_Serialize = {
      id: "layer_product_photo",
      name: "商品写真テクスチャ",
      kind: "image",
      visible: true,
      opacity: 1,
      blendMode: "normal",
      sourcePath: "/samples/product.png",
      adjustment: baseProject.masterAdjustment,
      locked: false,
    };
    const titleLayer: LayerDto_Serialize = {
      id: "layer_heading_main",
      name: "メイン見出し",
      kind: "text",
      visible: true,
      opacity: 1,
      blendMode: "normal",
      sourcePath: null,
      adjustment: baseProject.masterAdjustment,
      locked: false,
      textSpec: { ...DEFAULT_TEXT_SPEC, text: "新作リリース" },
    };
    const subTitleLayer: LayerDto_Serialize = {
      id: "layer_heading_sub",
      name: "サブコピー",
      kind: "text",
      visible: true,
      opacity: 0.9,
      blendMode: "normal",
      sourcePath: null,
      adjustment: baseProject.masterAdjustment,
      locked: false,
      textSpec: { ...DEFAULT_TEXT_SPEC, text: "限定モデル登場", fontSize: 32 },
    };

    const project: ProjectSnapshotDto_Serialize = {
      ...baseProject,
      layers: [bgLayer, shapeMaskBaseLayer, photoClippedLayer, titleLayer, subTitleLayer],
    };
    const studio = buildMockStudioController(project, {
      selectedLayerId: photoClippedLayer.id,
    });

    // 初期描画：ヘッダーの「＋グループ」ボタンと各レイヤーのクリッピングマスク「↳」ボタンが存在する
    const initialHtml = renderToStaticMarkup(createElement(LayersPanel, { studio }));
    expect(initialHtml).toContain('data-testid="create-layer-group-btn"');
    expect(initialHtml).toContain("＋グループ");
    expect(initialHtml).toContain(`data-layer-clip-toggle="${photoClippedLayer.id}"`);
    expect(initialHtml).toContain("↳");

    // 1. グループ作成・名前変更・レイヤー所属（見出し 2 レイヤーを「見出しセット」へまとめる）
    const group = layerGroupActions.createGroup(project.id, { name: "見出しグループ" });
    layerGroupActions.renameGroup(project.id, group.id, "見出しセット");
    layerGroupActions.assignLayerToGroup(project.id, titleLayer.id, group.id);
    layerGroupActions.assignLayerToGroup(project.id, subTitleLayer.id, group.id);

    const stateAfterGrouping = getProjectLayerGroupState(project.id);
    expect(findLayerGroup(stateAfterGrouping, titleLayer.id)?.name).toBe("見出しセット");
    expect(findLayerGroup(stateAfterGrouping, subTitleLayer.id)?.id).toBe(group.id);
    expect(findLayerGroup(stateAfterGrouping, bgLayer.id)).toBeNull();

    // 2. 商品写真レイヤーにクリッピングマスクを ON（直下の「型抜きベース図形」へ型抜き設定）
    const clippedNow = layerGroupActions.toggleClippingMask(project.id, photoClippedLayer.id);
    expect(clippedNow).toBe(true);
    expect(isLayerClippedToBelow(getProjectLayerGroupState(project.id), photoClippedLayer.id)).toBe(
      true,
    );
    expect(
      resolveClippingBaseLayerId(
        project.layers,
        photoClippedLayer.id,
        getProjectLayerGroupState(project.id).clippedToBelow,
      ),
    ).toBe(shapeMaskBaseLayer.id);

    // LayersPanel にグループ行・インデント所属レイヤー・クリッピングマスク型抜きインジケータが反映される
    const groupedHtml = renderToStaticMarkup(createElement(LayersPanel, { studio }));
    expect(groupedHtml).toContain(`data-layer-group-row="${group.id}"`);
    expect(groupedHtml).toContain("見出しセット");
    expect(groupedHtml).toContain(`data-group-member-count="${group.id}"`);
    expect(groupedHtml).toContain(`data-layer-group-id="${group.id}"`);
    expect(groupedHtml).toContain('data-layer-indented="true"');
    expect(groupedHtml).toContain("メイン見出し");
    expect(groupedHtml).toContain("サブコピー");
    expect(groupedHtml).toContain(`data-layer-clip-indicator="${photoClippedLayer.id}"`);
    expect(groupedHtml).toContain("型抜き");
    expect(groupedHtml).toContain('data-layer-clipped="true"');

    // 3. グループを折りたたむと、所属レイヤーがパネルから隠れ、グループ外レイヤーは残る
    layerGroupActions.toggleGroupCollapsed(project.id, group.id, true);
    const collapsedHtml = renderToStaticMarkup(createElement(LayersPanel, { studio }));
    expect(collapsedHtml).toContain('data-group-collapsed="true"');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain("メイン見出し");
    expect(collapsedHtml).not.toContain("サブコピー");
    expect(collapsedHtml).toContain("商品写真テクスチャ");
    expect(collapsedHtml).toContain("背景グラデーション");

    // 4. グループ展開＆一括非表示切替が実効可視状態へ反映される
    layerGroupActions.toggleGroupCollapsed(project.id, group.id, false);
    const nextGroupVisible = layerGroupActions.toggleGroupVisibility(project.id, group.id, false);
    expect(nextGroupVisible).toBe(false);
    expect(isLayerEffectivelyVisible(titleLayer, getProjectLayerGroupState(project.id))).toBe(
      false,
    );
    expect(isLayerEffectivelyVisible(bgLayer, getProjectLayerGroupState(project.id))).toBe(true);

    const hiddenGroupHtml = renderToStaticMarkup(createElement(LayersPanel, { studio }));
    expect(hiddenGroupHtml).toContain('data-group-visible="false"');
    expect(hiddenGroupHtml).toContain("メイン見出し");

    // 5. 階層・クリッピングマスク状態のシリアライズ＆復元ラウンドトリップ
    const serialized = layerGroupActions.serializeProjectState(project.id);
    layerGroupActions.resetLayerGroupStore(project.id);
    expect(getProjectLayerGroupState(project.id).groups).toHaveLength(0);

    const restored = layerGroupActions.hydrateProjectState(project.id, serialized);
    expect(restored.groups).toHaveLength(1);
    expect(restored.groups[0].name).toBe("見出しセット");
    expect(restored.groups[0].layerIds).toEqual([titleLayer.id, subTitleLayer.id]);
    expect(restored.clippedToBelow[photoClippedLayer.id]).toBe(true);

    // 6. 所属解除とクリッピングマスク解除が即座に反映される
    layerGroupActions.removeLayerFromGroup(project.id, subTitleLayer.id);
    layerGroupActions.toggleClippingMask(project.id, photoClippedLayer.id, false);
    expect(findLayerGroup(getProjectLayerGroupState(project.id), subTitleLayer.id)).toBeNull();
    expect(isLayerClippedToBelow(getProjectLayerGroupState(project.id), photoClippedLayer.id)).toBe(
      false,
    );
  });
});
