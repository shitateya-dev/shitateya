import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  CLOSE_PHOTO_POPOVERS_EVENT,
  dispatchClosePhotoPopovers,
  executeAlignPhotoLayers,
  executeDistributePhotoLayers,
} from "../features/photo/AlignDistributePopover";
import {
  computeAlignLayersPlan,
  computeDistributeLayersPlan,
  getPhotoGuidesStorageKey,
  loadPhotoGuides,
  photoGuidesStoreActions,
  savePhotoGuides,
  snapLayerPosition,
} from "../features/photo/guidesAlignmentEngine";
import { PhotoOptionBar } from "../features/photo/PhotoOptionBar";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import {
  DEFAULT_LAYER_TRANSFORM,
  DEFAULT_SHAPE_SPEC,
  getPhotoProState,
  photoProActions,
  resolveEffectiveLayerTransform,
} from "../features/photo/photoProStore";
import {
  computeLayerBoundingBox,
  estimateLayerBaseExtent,
} from "../features/photo/photoTransformHandles";
import type {
  LayerDto_Serialize,
  LayerTransformDto,
  ProjectSnapshotDto_Serialize,
} from "../generated/bindings";

function installMockLocalStorage(): Storage {
  const store = new Map<string, string>();
  const mock: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mock,
    configurable: true,
    writable: true,
  });
  return mock;
}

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
      version: "0.0.14",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
    workspace: "photo",
    density: "laptop",
    viewportWidth: 1280,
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
  photoGuidesStoreActions.resetAll({ clearStorage: true });
});

describe("Issue #283: Photo ガイド線・スマートスナップ・ワンクリック整列＆等間隔配置シナリオ", () => {
  it("シナリオ 1: 単一レイヤーの 6 方向キャンバス整列と 3 レイヤーの水平・垂直等間隔配置が正確に反映される", async () => {
    const canvasW = 1920;
    const canvasH = 1080;

    // 1. 単一レイヤーをキャンバス基準で left / center_x / right / top / center_y / bottom へ整列
    const single = [{ layerId: "badge", x: 420, y: 260, width: 400, height: 200 }];
    expect(computeAlignLayersPlan(single, canvasW, canvasH, "left")[0]).toMatchObject({
      layerId: "badge",
      x: 0,
      y: 260,
      offsetX: -760,
    });
    expect(computeAlignLayersPlan(single, canvasW, canvasH, "center_x")[0]).toMatchObject({
      layerId: "badge",
      x: 760,
      y: 260,
      offsetX: 0,
    });
    expect(computeAlignLayersPlan(single, canvasW, canvasH, "right")[0]).toMatchObject({
      layerId: "badge",
      x: 1520,
      y: 260,
      offsetX: 760,
    });
    expect(computeAlignLayersPlan(single, canvasW, canvasH, "top")[0]).toMatchObject({
      layerId: "badge",
      x: 420,
      y: 0,
      offsetY: -440,
    });
    expect(computeAlignLayersPlan(single, canvasW, canvasH, "center_y")[0]).toMatchObject({
      layerId: "badge",
      x: 420,
      y: 440,
      offsetY: 0,
    });
    expect(computeAlignLayersPlan(single, canvasW, canvasH, "bottom")[0]).toMatchObject({
      layerId: "badge",
      x: 420,
      y: 880,
      offsetY: 440,
    });

    // 2. 複数レイヤー整列は選択範囲バウンディングボックス基準で揃い、ロック中レイヤーは動かさない
    const multi = [
      { layerId: "l1", x: 100, y: 120, width: 200, height: 80 },
      { layerId: "l2", x: 500, y: 300, width: 300, height: 100 },
      { layerId: "locked", x: 900, y: 500, width: 100, height: 100, locked: true },
    ];
    const multiRight = computeAlignLayersPlan(multi, canvasW, canvasH, "right");
    expect(multiRight).toHaveLength(2);
    expect(multiRight.find((item) => item.layerId === "l1")?.x).toBe(600);
    expect(multiRight.find((item) => item.layerId === "l2")?.x).toBe(500);

    // 3. 3 レイヤーの水平・垂直等間隔配置（先頭・末尾を固定し、中間ギャップが完全一致する）
    const horizontalCards = [
      { layerId: "card-c", x: 1000, y: 200, width: 200, height: 120 },
      { layerId: "card-a", x: 100, y: 200, width: 200, height: 120 },
      { layerId: "card-b", x: 350, y: 200, width: 200, height: 120 },
    ];
    const distributedH = computeDistributeLayersPlan(
      horizontalCards,
      "horizontal",
      canvasW,
      canvasH,
    );
    expect(distributedH.map((item) => item.layerId)).toEqual(["card-a", "card-b", "card-c"]);
    expect(distributedH[0].x).toBe(100);
    expect(distributedH[1].x).toBe(550); // gap1 = 550 - 300 = 250, gap2 = 1000 - 750 = 250
    expect(distributedH[2].x).toBe(1000);

    const verticalItems = [
      { layerId: "row-3", x: 120, y: 800, width: 300, height: 100 },
      { layerId: "row-1", x: 120, y: 100, width: 300, height: 100 },
      { layerId: "row-2", x: 120, y: 240, width: 300, height: 200 },
    ];
    const distributedV = computeDistributeLayersPlan(verticalItems, "vertical", canvasW, canvasH);
    expect(distributedV.map((item) => item.layerId)).toEqual(["row-1", "row-2", "row-3"]);
    expect(distributedV[0].y).toBe(100);
    expect(distributedV[1].y).toBe(400); // gap1 = 400 - 200 = 200, gap2 = 800 - 600 = 200
    expect(distributedV[2].y).toBe(800);

    // 2 枚未満・2 枚では等間隔配置プランを返さない
    expect(computeDistributeLayersPlan(horizontalCards.slice(0, 2), "horizontal")).toEqual([]);

    // 4. 実プロジェクトの 3 シェイプレイヤーに対して executeDistributePhotoLayers を実行し実変換へ反映
    const client = createBrowserStudioClient();
    const base = await client.createProject({
      name: "Banner_Distribute_283",
      canvas: { width: canvasW, height: canvasH, fps: 30, backgroundHex: "#141518" },
    });
    await client.addLayer({
      projectId: base.id,
      name: "カード左",
      kind: "solid_fill",
      sourcePath: null,
    });
    await client.addLayer({
      projectId: base.id,
      name: "カード中",
      kind: "solid_fill",
      sourcePath: null,
    });
    const p3 = await client.addLayer({
      projectId: base.id,
      name: "カード右",
      kind: "solid_fill",
      sourcePath: null,
    });
    const shapeLayers: LayerDto_Serialize[] = p3.layers.map((layer) => ({
      ...layer,
      shapeSpec: { ...DEFAULT_SHAPE_SPEC },
    }));
    const projectWithShapes: ProjectSnapshotDto_Serialize = { ...p3, layers: shapeLayers };
    const studio = buildMockStudioController(projectWithShapes);

    photoProActions.setLayerTransformOverride(shapeLayers[0].id, {
      ...DEFAULT_LAYER_TRANSFORM,
      offsetX: -500,
      scaleX: 0.3,
      scaleY: 0.3,
    });
    photoProActions.setLayerTransformOverride(shapeLayers[1].id, {
      ...DEFAULT_LAYER_TRANSFORM,
      offsetX: -220,
      scaleX: 0.3,
      scaleY: 0.3,
    });
    photoProActions.setLayerTransformOverride(shapeLayers[2].id, {
      ...DEFAULT_LAYER_TRANSFORM,
      offsetX: 500,
      scaleX: 0.3,
      scaleY: 0.3,
    });

    await executeDistributePhotoLayers(studio, projectWithShapes, shapeLayers, "horizontal");
    const middleAfter = resolveEffectiveLayerTransform(shapeLayers[1], getPhotoProState());
    expect(middleAfter.offsetX).toBe(0);
  });

  it("シナリオ 2: 三分割・中央クロスガイドのプロジェクト別永続化と 8px スマートスナップ（ON/OFF・案内線描画）", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const projectA = await client.createProject({
      name: "Thumb_RuleOfThirds",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const projectB = await client.createProject({
      name: "Poster_CenterCross",
      canvas: { width: 1080, height: 1350, fps: 30, backgroundHex: "#141518" },
    });

    // 作品 A に三分割プリセット、作品 B に中央クロスプリセットを適用し、別キーで永続化されることを確認
    const stateA = photoGuidesStoreActions.applyPreset(projectA.id, "rule_of_thirds");
    expect(stateA.guides).toHaveLength(4);
    expect(storage.getItem(getPhotoGuidesStorageKey(projectA.id))).not.toBeNull();

    const stateB = photoGuidesStoreActions.applyPreset(projectB.id, "center_cross");
    expect(stateB.guides).toHaveLength(2);
    expect(storage.getItem(getPhotoGuidesStorageKey(projectB.id))).not.toBeNull();

    // メモリキャッシュ破棄（リロード相当）後も作品ごとのガイド設定が完全復元される
    photoGuidesStoreActions.resetAll({ clearStorage: false });
    const reloadedA = loadPhotoGuides(projectA.id);
    const reloadedB = loadPhotoGuides(projectB.id);
    expect(reloadedA.guides).toHaveLength(4);
    expect(
      reloadedA.guides.some(
        (g) => g.axis === "vertical" && Math.abs(g.positionRatio - 0.3333) < 0.001,
      ),
    ).toBe(true);
    expect(reloadedB.guides).toHaveLength(2);
    expect(reloadedB.guides.every((g) => g.positionRatio === 0.5)).toBe(true);

    // safe_margin_5 プリセットの保存・復元も検証
    savePhotoGuides(projectB.id, photoGuidesStoreActions.applyPreset(projectB.id, "safe_margin_5"));
    expect(loadPhotoGuides(projectB.id).guides.map((g) => g.positionRatio)).toEqual([
      0.05, 0.95, 0.05, 0.95,
    ]);

    // キャンバス中央 (0.5) へ 8px 以内で吸着し activeSnapLines (kind: "center") を出力
    const snapCenter = snapLayerPosition(
      765, // layer center = 765 + 200 = 965 (5px away from 960)
      444, // layer center = 444 + 100 = 544 (4px away from 540)
      400,
      200,
      1920,
      1080,
      [],
      [],
      8,
      true,
    );
    expect(snapCenter.snappedX).toBe(760);
    expect(snapCenter.snappedY).toBe(440);
    expect(snapCenter.activeSnapLines).toEqual([
      { axis: "vertical", positionRatio: 0.5, kind: "center" },
      { axis: "horizontal", positionRatio: 0.5, kind: "center" },
    ]);

    // 縦ガイド (33.33% = 640px) へ左端が 8px 以内で吸着し kind: "guide" を出力
    const snapGuide = snapLayerPosition(
      645, // 5px from 639.936
      150,
      300,
      120,
      1920,
      1080,
      reloadedA.guides,
      [],
      8,
      true,
    );
    expect(Math.abs(snapGuide.snappedX - 0.3333 * 1920)).toBeLessThan(0.5);
    expect(snapGuide.activeSnapLines).toContainEqual({
      axis: "vertical",
      positionRatio: 0.3333,
      kind: "guide",
    });

    // 兄弟レイヤーの右端へ吸着し kind: "sibling" を出力
    const snapSibling = snapLayerPosition(
      406, // 6px from sibling right edge 400
      100,
      200,
      100,
      1920,
      1080,
      [],
      [{ x: 100, y: 50, width: 300, height: 100 }],
      8,
      true,
    );
    expect(snapSibling.snappedX).toBe(400);
    expect(snapSibling.activeSnapLines).toContainEqual({
      axis: "vertical",
      positionRatio: Number((400 / 1920).toFixed(4)),
      kind: "sibling",
    });

    // snapEnabled == false のときは吸着せず案内線も出ない
    const snapDisabled = snapLayerPosition(
      765,
      444,
      400,
      200,
      1920,
      1080,
      reloadedA.guides,
      [],
      8,
      false,
    );
    expect(snapDisabled.snappedX).toBe(765);
    expect(snapDisabled.snappedY).toBe(444);
    expect(snapDisabled.activeSnapLines).toEqual([]);

    // PhotoViewport にシアン色のカスタムガイド線が描画され、非表示切替で消える
    const withLayer = await client.addLayer({
      projectId: projectA.id,
      name: "背景写真",
      kind: "solid_fill",
      sourcePath: null,
    });
    const studioA = buildMockStudioController(withLayer);
    photoGuidesStoreActions.reloadFromStorage(projectA.id);

    const visibleHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio: studioA }));
    expect(visibleHtml).toContain('data-testid="photo-custom-guides-overlay"');
    expect(visibleHtml).toContain('data-testid="photo-custom-guide-line"');
    expect(visibleHtml).toContain("pointer-events-none");
    expect(visibleHtml).toContain("#22d3ee");

    photoGuidesStoreActions.setVisible(projectA.id, false);
    const hiddenHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio: studioA }));
    expect(hiddenHtml).not.toContain('data-testid="photo-custom-guides-overlay"');
  });

  it("シナリオ 3: PhotoOptionBar に日本語の「整列・ガイド」UI が単一行で収まり、32bit 高精度表示を維持しつつ実レイヤー整列を実行できる", async () => {
    installMockLocalStorage();
    const client = createBrowserStudioClient();
    const emptyProject = await client.createProject({
      name: "OptionBar_Compact_1280x720",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });

    // 1. レイヤー未追加時の閉じたオプションバー: 32bit 高精度表示を保持し「整列・ガイド」ボタンが単一行に収まる
    const emptyStudio = buildMockStudioController(emptyProject, {
      density: "laptop",
      viewportWidth: 1280,
    });
    const closedHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio: emptyStudio }));
    expect(closedHtml).toContain('data-testid="photo-option-bar"');
    expect(closedHtml).toContain("h-[30px]");
    expect(closedHtml).toContain('data-testid="photo-option-bar-canvas-summary"');
    expect(closedHtml).toContain("1280 × 720 px · 32bit 高精度 非破壊合成");
    expect(closedHtml).toContain('data-testid="photo-guides-align-trigger"');
    expect(closedHtml).toContain("整列・ガイド");
    expect(closedHtml).not.toContain("Linear f32");

    // 2. レイヤー追加後、ポップオーバーを開くと全 6 整列・2 等間隔・ガイド操作・3 プリセットが自然な日本語で表示される
    const withLayer = await client.addLayer({
      projectId: emptyProject.id,
      name: "見出しバッジ",
      kind: "solid_fill",
      sourcePath: null,
    });
    const shapeLayer: LayerDto_Serialize = {
      ...withLayer.layers[0],
      shapeSpec: { ...DEFAULT_SHAPE_SPEC },
    };
    const projectWithShape: ProjectSnapshotDto_Serialize = {
      ...withLayer,
      layers: [shapeLayer],
    };
    photoGuidesStoreActions.applyPreset(projectWithShape.id, "center_cross");

    const studio = buildMockStudioController(projectWithShape, {
      density: "laptop",
      viewportWidth: 1280,
      selectedLayerId: shapeLayer.id,
    });
    const openHtml = renderToStaticMarkup(
      createElement(PhotoOptionBar, { studio, initialGuidesPopoverOpen: true }),
    );
    expect(openHtml).toContain('data-testid="photo-guides-align-popover"');
    for (const label of [
      "左揃え",
      "水平中央",
      "右揃え",
      "上揃え",
      "垂直中央",
      "下揃え",
      "水平等間隔",
      "垂直等間隔",
      "ガイド表示",
      "吸着 (スナップ)",
      "縦ガイド追加",
      "横ガイド追加",
      "中央クロス",
      "三分割",
      "余白5%",
      "全ガイド消去",
    ]) {
      expect(openHtml).toContain(label);
    }
    // 生英語の専門用語を露出しない
    expect(openHtml).not.toContain("Linear f32");
    expect(openHtml).not.toContain("Smart Guides");
    expect(openHtml).not.toContain("Rule of Thirds");
    expect(openHtml).not.toContain("Safe Margin");

    // 3. 整列実行が executeSetLayerTransform 経由で実レイヤー座標を更新する
    photoProActions.setLayerTransformOverride(shapeLayer.id, {
      ...DEFAULT_LAYER_TRANSFORM,
      offsetX: 180,
      offsetY: -120,
    });
    const dispatchedTransforms: Array<{ layerId: string; transform: LayerTransformDto }> = [];
    const onSetLayerTransform = vi.fn((layerId: string, transform: LayerTransformDto) => {
      dispatchedTransforms.push({ layerId, transform });
    });

    await executeAlignPhotoLayers(studio, projectWithShape, [shapeLayer], "left", {
      reference: "canvas",
      onSetLayerTransform,
    });
    expect(onSetLayerTransform).toHaveBeenCalledTimes(1);
    const leftTransform = resolveEffectiveLayerTransform(shapeLayer, getPhotoProState());
    const baseExtent = estimateLayerBaseExtent(shapeLayer, 1280, 720);
    const leftBox = computeLayerBoundingBox(baseExtent, leftTransform, 1280, 720);
    expect(Math.abs(leftBox.aabb.left)).toBeLessThanOrEqual(1);

    await executeAlignPhotoLayers(studio, projectWithShape, [shapeLayer], "center_x", {
      reference: "canvas",
      onSetLayerTransform,
    });
    await executeAlignPhotoLayers(studio, projectWithShape, [shapeLayer], "center_y", {
      reference: "canvas",
      onSetLayerTransform,
    });
    const centeredTransform = resolveEffectiveLayerTransform(shapeLayer, getPhotoProState());
    expect(centeredTransform.offsetX).toBe(0);
    expect(centeredTransform.offsetY).toBe(0);
    expect(dispatchedTransforms).toHaveLength(3);

    // 4. (Issue #318) ポップオーバーの z-index はドロワー (z-40) より下の z-20 とし、ドロワー開放イベントを配信できる
    expect(openHtml).toContain('data-testid="photo-guides-align-popover"');
    expect(openHtml).toContain("z-20");
    expect(openHtml).not.toMatch(/data-testid="photo-guides-align-popover"[^>]*z-50/);
    expect(CLOSE_PHOTO_POPOVERS_EVENT).toBe("shitateya:close-photo-popovers");
    expect(typeof dispatchClosePhotoPopovers).toBe("function");
  });
});
