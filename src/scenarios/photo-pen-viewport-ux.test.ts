import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoToolBar } from "../features/photo/PhotoToolBar";
import {
  computeFloatingPathBarPosition,
  isPointNearPathOrigin,
  PhotoViewport,
} from "../features/photo/PhotoViewport";
import { getPhotoProState, photoProActions } from "../features/photo/photoProStore";
import { setSelectionInverted } from "../features/photo/photoTransformHandles";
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
      version: "0.0.9",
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

describe("Issue #127 第2弾: Photo キャンバス上ベクターペン曲線パス & 自由/多角形なげなわ対話 UI 利用者シナリオ", () => {
  it("シナリオ 1: ペンツールでアンカー追加・ベジェ制御ハンドル引き出し・閉曲線確定・フェザー付き選択マスク生成ができる", () => {
    photoProActions.setExtendedTool("pen");
    expect(getPhotoProState().extendedTool).toBe("pen");

    // 120x120 キャンバス中央 (60, 60) に半径 34px の 4 アンカー 3 次ベジェ円パスを対話的に描く
    const cx = 60;
    const cy = 60;
    const r = 34;
    const kappa = r * 0.55228475;

    const top = photoProActions.addPenAnchor(cx, cy - r);
    photoProActions.dragPenAnchorHandle(top.id, cx + kappa, cy - r);

    const right = photoProActions.addPenAnchor(cx + r, cy);
    photoProActions.dragPenAnchorHandle(right.id, cx + r, cy + kappa);

    const bottom = photoProActions.addPenAnchor(cx, cy + r);
    photoProActions.dragPenAnchorHandle(bottom.id, cx - kappa, cy + r);

    const left = photoProActions.addPenAnchor(cx - r, cy);
    photoProActions.dragPenAnchorHandle(left.id, cx - r, cy - kappa);

    // 誤配置アンカーを Backspace 相当で取り消せる
    photoProActions.addPenAnchor(10, 10);
    expect(getPhotoProState().draftPenPath?.anchors).toHaveLength(5);
    photoProActions.removeLastPenAnchor();
    expect(getPhotoProState().draftPenPath?.anchors).toHaveLength(4);

    // 対称ハンドルが自動生成されていること
    const draftTop = getPhotoProState().draftPenPath?.anchors[0];
    expect(draftTop?.outHandle?.x).toBeCloseTo(cx + kappa, 3);
    expect(draftTop?.inHandle?.x).toBeCloseTo(cx - kappa, 3);

    // 始点近傍スナップ判定がスケールに応じて正しく機能すること
    expect(isPointNearPathOrigin({ x: cx + 4, y: cy - r + 3 }, { x: cx, y: cy - r }, 1)).toBe(true);
    expect(isPointNearPathOrigin({ x: cx + 30, y: cy }, { x: cx, y: cy - r }, 1)).toBe(false);

    // 始点クリックまたは Enter で閉曲線確定
    const committed = photoProActions.commitPenPath();
    expect(committed).not.toBeNull();
    expect(committed?.closed).toBe(true);
    expect(getPhotoProState().draftPenPath).toBeNull();
    expect(getPhotoProState().committedPenPath?.closed).toBe(true);

    // フェザー 5px を設定して選択マスクへ変換
    photoProActions.setPathFeatherPx(5);
    expect(getPhotoProState().pathFeatherPx).toBe(5);

    const width = 120;
    const height = 120;
    const mask = photoProActions.convertCommittedPathToSelectionMask(width, height);
    expect(mask).not.toBeNull();
    expect(mask?.source).toBe("pen");
    expect(mask?.featherPx).toBe(5);
    expect(mask?.alphaMask.length).toBe(width * height);
    expect(mask?.svgPathD).toContain("C ");
    expect(mask?.svgPathD.endsWith("Z")).toBe(true);

    // 内部は不透明 (255)、四隅は透明 (0)、円周エッジはフェザー補間 (0 < alpha < 255)
    expect(mask?.alphaMask[60 * width + 60]).toBe(255);
    expect(mask?.alphaMask[4 * width + 4]).toBe(0);
    expect(mask?.alphaMask[115 * width + 115]).toBe(0);
    const edgeAlpha = mask?.alphaMask[60 * width + (cx + r)] ?? 0;
    expect(edgeAlpha).toBeGreaterThan(0);
    expect(edgeAlpha).toBeLessThan(255);

    // バウンディング矩形も selection へ同期される
    expect(getPhotoProState().selection).not.toBeNull();
    expect(getPhotoProState().selection?.featherPx).toBe(5);

    // フェザーを 0px へ即時調整すると選択マスクが再ラスタライズされ境界がシャープになる
    photoProActions.setPathFeatherPx(0);
    const sharpMask = getPhotoProState().pathSelectionMask;
    expect(sharpMask?.featherPx).toBe(0);
    expect(sharpMask?.alphaMask[60 * width + (cx - 2)]).toBe(255);
    expect(sharpMask?.alphaMask[60 * width + (cx + r + 3)]).toBe(0);

    // Esc 取り消し挙動：新規ドラフトを途中でキャンセルできる
    photoProActions.addPenAnchor(15, 15);
    photoProActions.addPenAnchor(45, 25);
    expect(getPhotoProState().draftPenPath?.anchors).toHaveLength(2);
    photoProActions.cancelDraftPath();
    expect(getPhotoProState().draftPenPath).toBeNull();
  });

  it("シナリオ 2: 自由なげなわと多角形なげなわの描画・確定・選択マスク変換・クリアが一貫して動作する", () => {
    const width = 120;
    const height = 120;

    // 1. 自由なげなわ：手ブレを含む円周ドラッグ軌跡を確定し、RDP 簡略化＋マスク変換
    photoProActions.setExtendedTool("lasso");
    const sampleCount = 72;
    photoProActions.startFreehandLasso({ x: 92, y: 60 });
    for (let i = 1; i <= sampleCount; i += 1) {
      const angle = (i / sampleCount) * Math.PI * 2;
      const jitter = i % 2 === 0 ? 0.4 : -0.4;
      photoProActions.appendLassoPoint({
        x: 60 + (32 + jitter) * Math.cos(angle),
        y: 60 + (32 + jitter) * Math.sin(angle),
      });
    }
    expect(getPhotoProState().draftLasso?.mode).toBe("freehand");
    expect(getPhotoProState().draftLasso?.points.length).toBeGreaterThan(50);

    const freehandCommitted = photoProActions.commitFreehandLasso();
    expect(freehandCommitted).not.toBeNull();
    expect(freehandCommitted?.mode).toBe("freehand");
    expect(freehandCommitted?.closed).toBe(true);
    expect(freehandCommitted?.points.length).toBeLessThan(sampleCount);

    const freehandMask = photoProActions.convertCommittedPathToSelectionMask(width, height, {
      featherPx: 0,
    });
    expect(freehandMask?.source).toBe("lasso");
    expect(freehandMask?.alphaMask[60 * width + 60]).toBe(255);
    expect(freehandMask?.alphaMask[8 * width + 8]).toBe(0);

    // クリア操作で確定なげなわ・選択マスク・選択範囲がすべて解除される
    photoProActions.clearVectorPaths();
    expect(getPhotoProState().committedLasso).toBeNull();
    expect(getPhotoProState().pathSelectionMask).toBeNull();
    expect(getPhotoProState().selection).toBeNull();

    // 2. 多角形なげなわ：凹みのある L 字頂点を順にクリック追加し、ダブルクリック/始点クリック相当で確定
    photoProActions.setExtendedTool("polygonal_lasso");
    const lVertices = [
      { x: 20, y: 20 },
      { x: 55, y: 20 },
      { x: 55, y: 65 },
      { x: 100, y: 65 },
      { x: 100, y: 100 },
      { x: 20, y: 100 },
    ];
    for (const pt of lVertices) {
      photoProActions.addPolygonalLassoVertex(pt);
    }
    // 誤クリックした頂点を 1 つ取り消して入れ直す
    photoProActions.addPolygonalLassoVertex({ x: 5, y: 5 });
    expect(getPhotoProState().draftLasso?.points).toHaveLength(7);
    photoProActions.removeLastLassoVertex();
    expect(getPhotoProState().draftLasso?.points).toHaveLength(6);

    const polyCommitted = photoProActions.commitPolygonalLasso();
    expect(polyCommitted).not.toBeNull();
    expect(polyCommitted?.mode).toBe("polygonal");
    expect(polyCommitted?.closed).toBe(true);
    expect(polyCommitted?.points).toHaveLength(6);

    const polyMask = photoProActions.convertCommittedPathToSelectionMask(width, height, {
      featherPx: 0,
      fillRule: "evenodd",
    });
    expect(polyMask?.source).toBe("polygonal_lasso");
    // L 字内部は不透明 (255)、右上の凹み (80, 40) と外周 (8, 8) は透明 (0)
    expect(polyMask?.alphaMask[40 * width + 35]).toBe(255);
    expect(polyMask?.alphaMask[85 * width + 80]).toBe(255);
    expect(polyMask?.alphaMask[40 * width + 80]).toBe(0);
    expect(polyMask?.alphaMask[8 * width + 8]).toBe(0);

    // 確定パス上のフローティングミニバー座標計算（下辺に余裕があれば below、画面下端付近なら above）
    const belowBar = computeFloatingPathBarPosition(
      { x: 300, y: 200, width: 400, height: 300 },
      1920,
      1080,
    );
    expect(belowBar.placement).toBe("below");
    const aboveBar = computeFloatingPathBarPosition(
      { x: 300, y: 700, width: 400, height: 360 },
      1920,
      1080,
    );
    expect(aboveBar.placement).toBe("above");

    // クリアで完全リセット
    photoProActions.clearVectorPaths();
    expect(getPhotoProState().committedLasso).toBeNull();
    expect(getPhotoProState().draftLasso).toBeNull();
    expect(getPhotoProState().pathSelectionMask).toBeNull();
  });

  it("シナリオ 3: 拡張後 PhotoToolBar と PhotoViewport の SSR 描画（ペン・自由/多角形なげなわ・SVG オーバーレイ・フローティングミニバー・マーチングアンツ）", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Pen_Lasso_Viewport_SSR",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "商品切り抜きベース",
      kind: "image",
      sourcePath: "/samples/product.png",
    });
    const studio = buildMockStudioController(withLayer);

    // 1. PhotoToolBar にペンツール (P)・自由なげなわ (L)・多角形なげなわが既存ツールと共に描画される
    const toolBarHtml = renderToStaticMarkup(createElement(PhotoToolBar, { studio }));
    expect(toolBarHtml).toContain('data-photo-tool="pen"');
    expect(toolBarHtml).toContain('data-tool-shortcut="P"');
    expect(toolBarHtml).toContain("ペンツール");
    expect(toolBarHtml).toContain('data-photo-tool="lasso"');
    expect(toolBarHtml).toContain('data-tool-shortcut="L"');
    expect(toolBarHtml).toContain("自由なげなわ");
    expect(toolBarHtml).toContain('data-photo-tool="polygonal_lasso"');
    expect(toolBarHtml).toContain("多角形なげなわ");
    // 既存ツールも欠落していないこと
    for (const existingTool of ["select", "marquee", "crop", "healing", "clone", "brush", "mask"]) {
      expect(toolBarHtml).toContain(`data-photo-tool="${existingTool}"`);
    }

    // 2. ペンツール描画中：未確定ベジェ曲線・アンカー点・制御ハンドル・操作ヒントが SVG オーバーレイへ描画される
    photoProActions.setExtendedTool("pen");
    const a1 = photoProActions.addPenAnchor(320, 180);
    photoProActions.dragPenAnchorHandle(a1.id, 420, 180);
    const a2 = photoProActions.addPenAnchor(640, 360);
    photoProActions.dragPenAnchorHandle(a2.id, 640, 460);
    photoProActions.addPenAnchor(320, 540);

    const draftPenHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(draftPenHtml).toContain('data-testid="vector-path-overlay"');
    expect(draftPenHtml).toContain('data-testid="vector-pen-svg-path"');
    expect(draftPenHtml).toContain('data-path-closed="false"');
    expect(draftPenHtml).toContain(`data-pen-anchor="${a1.id}"`);
    expect(draftPenHtml).toContain('data-pen-handle="in"');
    expect(draftPenHtml).toContain('data-pen-handle="out"');
    expect(draftPenHtml).toContain('data-testid="vector-path-tool-hint"');
    expect(draftPenHtml).not.toContain('data-testid="vector-path-action-bar"');

    // 3. 閉曲線確定後：確定パス上にフローティングミニバー「選択範囲へ変換」「フェザー調整」「クリア」が表示される
    photoProActions.commitPenPath();
    photoProActions.setPathFeatherPx(8);
    const committedPenHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(committedPenHtml).toContain('data-path-closed="true"');
    expect(committedPenHtml).toContain('data-testid="vector-path-action-bar"');
    expect(committedPenHtml).toContain('data-testid="vector-path-to-selection-btn"');
    expect(committedPenHtml).toContain("選択範囲へ変換");
    expect(committedPenHtml).toContain('data-testid="vector-path-feather-input"');
    expect(committedPenHtml).toContain("フェザー調整");
    expect(committedPenHtml).toContain('data-testid="vector-path-clear-btn"');
    expect(committedPenHtml).toContain("クリア");

    // 4. 選択範囲へ変換後：曲線パス沿いのマーチングアンツ SVG と「マスク適用中」バッジが描画される
    photoProActions.convertCommittedPathToSelectionMask(1280, 720);
    const maskedHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(maskedHtml).toContain('data-testid="selection-marquee-overlay"');
    expect(maskedHtml).toContain('data-testid="selection-path-marquee"');
    expect(maskedHtml).toContain('data-selection-source="pen"');
    expect(maskedHtml).toContain('data-testid="vector-path-mask-active-badge"');
    expect(maskedHtml).toContain("マスク適用中");

    // 5. 多角形なげなわ確定時の描画とクリア後の消去確認
    photoProActions.clearVectorPaths();
    photoProActions.setExtendedTool("polygonal_lasso");
    photoProActions.addPolygonalLassoVertex({ x: 200, y: 160 });
    photoProActions.addPolygonalLassoVertex({ x: 600, y: 160 });
    photoProActions.addPolygonalLassoVertex({ x: 520, y: 480 });
    photoProActions.commitPolygonalLasso();

    const committedLassoHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(committedLassoHtml).toContain('data-testid="lasso-committed-svg-path"');
    expect(committedLassoHtml).toContain('data-lasso-mode="polygonal"');
    expect(committedLassoHtml).toContain("多角形なげなわ");
    expect(committedLassoHtml).toContain('data-testid="vector-path-action-bar"');

    // クリア後はパスオーバーレイもミニバーも消える
    photoProActions.clearVectorPaths();
    const clearedHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(clearedHtml).not.toContain('data-testid="vector-path-overlay"');
    expect(clearedHtml).not.toContain('data-testid="vector-path-action-bar"');
    expect(clearedHtml).not.toContain('data-testid="selection-marquee-overlay"');
  });
});
