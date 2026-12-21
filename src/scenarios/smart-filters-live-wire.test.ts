import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import {
  applySmartFiltersToImageData,
  type PixelBufferLike,
  renderPhotoProToCanvas,
} from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  photoProActions,
  resolveProjectSmartFilters,
} from "../features/photo/photoProStore";
import {
  GRADIENT_MAP_PRESETS,
  SMART_FILTER_CATALOG,
  type SmartFilterKind,
} from "../features/photo/smartFilterMath";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

function createTestImageBuffer(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  const splitX = Math.floor(width / 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const base = x < splitX ? 70 : 195;
      const hash = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      const ripple = ((hash % 29) - 14) * ((x + y) % 2 === 0 ? 1 : -1);
      const r = Math.max(0, Math.min(255, base + ripple));
      const g = Math.max(0, Math.min(255, Math.round(base * 0.85) + ripple));
      const b = Math.max(0, Math.min(255, Math.round(base * 0.72) + ripple));
      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function createMockCanvasFromBuffer(buf: PixelBufferLike): HTMLCanvasElement {
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    clip: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    rect: () => {},
    ellipse: () => {},
    arc: () => {},
    fill: () => {},
    stroke: () => {},
    drawImage: () => {},
    fillText: () => {},
    strokeText: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    getImageData: () => buf,
    putImageData: (next: PixelBufferLike) => {
      if (next.data !== buf.data) {
        buf.data.set(next.data);
      }
    },
  };
  return {
    width: buf.width,
    height: buf.height,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

function countChangedPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
      changed += 1;
    }
  }
  return changed;
}

function assertToggleExpandedState(html: string, testId: string, expected: boolean): void {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`data-testid="${escaped}"[^>]*aria-expanded="${String(expected)}"`);
  expect(html).toMatch(pattern);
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
  photoProActions.resetPhotoProState();
});

describe("Issue #151 第2弾: 非破壊スマートフィルタースタックの Photo キャンバス実描画＆インスペクタ統合シナリオ", () => {
  it("シナリオ 1: photoProStore でスマートフィルターを積み上げ・並べ替え・調整すると photoProRenderer の出力ピクセルが即時変化し、全体バイパスで元画像へ完全復元される", async () => {
    const client = createBrowserStudioClient();
    const projectA = await client.createProject({
      name: "SmartFilters_Live_A",
      canvas: { width: 640, height: 480, fps: 30, backgroundHex: "#141518" },
    });
    const withLayerA = await client.addLayer({
      projectId: projectA.id,
      name: "夜景スナップ",
      kind: "image",
      sourcePath: "/samples/night_street.jpg",
    });
    const projectB = await client.createProject({
      name: "SmartFilters_Live_B",
      canvas: { width: 640, height: 480, fps: 30, backgroundHex: "#141518" },
    });

    // 1. フィルター未追加時のベースライン出力ピクセルを採取
    const baseSource = createTestImageBuffer(32, 24);
    const baselineBuf: PixelBufferLike = {
      width: baseSource.width,
      height: baseSource.height,
      data: new Uint8ClampedArray(baseSource.data),
    };
    const baselineHist = renderPhotoProToCanvas(
      createMockCanvasFromBuffer(baselineBuf),
      withLayerA,
      new Map(),
      {
        bypassAdjustment: false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
      },
    );
    expect(baselineHist).not.toBeNull();
    const baselinePixels = new Uint8ClampedArray(baselineBuf.data);

    // 2. photoProStore 経由でプロジェクト A へ 3 種フィルターを積み上げ（プロジェクト B は独立）
    photoProActions.addSmartFilter("vignette", withLayerA.id, "sf-vig");
    photoProActions.addSmartFilter("gradient_map", withLayerA.id, "sf-gm");
    photoProActions.addSmartFilter("film_grain", withLayerA.id, "sf-grain");

    const stackA = resolveProjectSmartFilters(getPhotoProState(), withLayerA.id);
    const stackB = resolveProjectSmartFilters(getPhotoProState(), projectB.id);
    expect(stackA.filters.map((f) => f.id)).toEqual(["sf-vig", "sf-gm", "sf-grain"]);
    expect(stackB.filters).toHaveLength(0);

    // フィルム粒子を強めのカラー粒子へ更新し、適用順序による差分も観測できるようにする
    const grainEntry = stackA.filters[2];
    if (grainEntry.kind !== "film_grain") throw new Error("unexpected filter kind");
    photoProActions.updateSmartFilter(
      {
        ...grainEntry,
        params: { amount: 70, size: 1.2, monochrome: false, seed: 2026 },
      },
      withLayerA.id,
    );

    // 3. renderPhotoProToCanvas は options.smartFilters 未指定でもストアのプロジェクト別スタックをライブ適用する
    const filteredBuf: PixelBufferLike = {
      width: baseSource.width,
      height: baseSource.height,
      data: new Uint8ClampedArray(baseSource.data),
    };
    const filteredHist = renderPhotoProToCanvas(
      createMockCanvasFromBuffer(filteredBuf),
      withLayerA,
      new Map(),
      {
        bypassAdjustment: false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
      },
    );
    expect(filteredHist).not.toBeNull();
    expect(countChangedPixels(baselinePixels, filteredBuf.data)).toBeGreaterThan(500);
    // グラデーションマップ＋周辺減光により平均 RGB 分布も変化する
    expect(filteredHist?.meanRgb).not.toEqual(baselineHist?.meanRgb);

    // 4. フィルターの並べ替え（フィルム粒子を先頭へ）で実描画ピクセルが変化する
    photoProActions.reorderSmartFilter(2, 0, withLayerA.id);
    expect(
      resolveProjectSmartFilters(getPhotoProState(), withLayerA.id).filters.map((f) => f.id),
    ).toEqual(["sf-grain", "sf-vig", "sf-gm"]);

    const reorderedBuf: PixelBufferLike = {
      width: baseSource.width,
      height: baseSource.height,
      data: new Uint8ClampedArray(baseSource.data),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(reorderedBuf), withLayerA, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    expect(countChangedPixels(filteredBuf.data, reorderedBuf.data)).toBeGreaterThan(100);

    // 5. 全体バイパスをオンにするとスタックを保持したまま元画像へピクセル完全一致で戻る
    photoProActions.setSmartFilterBypass(true, withLayerA.id);
    expect(resolveProjectSmartFilters(getPhotoProState(), withLayerA.id).bypass).toBe(true);
    expect(resolveProjectSmartFilters(getPhotoProState(), withLayerA.id).filters).toHaveLength(3);

    const bypassedBuf: PixelBufferLike = {
      width: baseSource.width,
      height: baseSource.height,
      data: new Uint8ClampedArray(baseSource.data),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(bypassedBuf), withLayerA, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    expect(bypassedBuf.data).toEqual(baselinePixels);

    // 6. バイパス解除後に Before/After 比較（bypassAdjustment: true）を使うと Before 側も元画像を維持する
    photoProActions.setSmartFilterBypass(false, withLayerA.id);
    const beforeCompareBuf: PixelBufferLike = {
      width: baseSource.width,
      height: baseSource.height,
      data: new Uint8ClampedArray(baseSource.data),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(beforeCompareBuf), withLayerA, new Map(), {
      bypassAdjustment: true,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    expect(beforeCompareBuf.data).toEqual(baselinePixels);

    // 7. 個別トグル・複製・削除・全消去がすべてストア経由で非破壊に機能する
    photoProActions.duplicateSmartFilter("sf-vig", withLayerA.id, "sf-vig-copy");
    expect(
      resolveProjectSmartFilters(getPhotoProState(), withLayerA.id).filters.map((f) => f.id),
    ).toEqual(["sf-grain", "sf-vig", "sf-vig-copy", "sf-gm"]);

    photoProActions.toggleSmartFilterEnabled("sf-vig-copy", false, withLayerA.id);
    expect(
      resolveProjectSmartFilters(getPhotoProState(), withLayerA.id).filters.find(
        (f) => f.id === "sf-vig-copy",
      )?.enabled,
    ).toBe(false);

    photoProActions.removeSmartFilter("sf-vig-copy", withLayerA.id);
    expect(
      resolveProjectSmartFilters(getPhotoProState(), withLayerA.id).filters.map((f) => f.id),
    ).toEqual(["sf-grain", "sf-vig", "sf-gm"]);

    photoProActions.clearSmartFilters(withLayerA.id);
    expect(resolveProjectSmartFilters(getPhotoProState(), withLayerA.id).filters).toHaveLength(0);
  });

  it("シナリオ 2: 全 6 種のスマートフィルターが Photo ライブ描画パイプライン（ブラウザ＆Tauri 経路）で実ピクセルを変化させる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "All_Six_SmartFilters_Live",
      canvas: { width: 640, height: 480, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "スタジオ撮影",
      kind: "image",
      sourcePath: "/samples/studio.jpg",
    });

    const baseSource = createTestImageBuffer(32, 24);
    const baselineBuf: PixelBufferLike = {
      width: baseSource.width,
      height: baseSource.height,
      data: new Uint8ClampedArray(baseSource.data),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(baselineBuf), withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    const baselinePixels = new Uint8ClampedArray(baselineBuf.data);

    const allKinds: readonly SmartFilterKind[] = SMART_FILTER_CATALOG.map((item) => item.kind);
    expect(allKinds).toHaveLength(6);

    for (const kind of allKinds) {
      photoProActions.clearSmartFilters(withLayer.id);
      photoProActions.addSmartFilter(kind, withLayer.id, `live-${kind}`);

      const buf: PixelBufferLike = {
        width: baseSource.width,
        height: baseSource.height,
        data: new Uint8ClampedArray(baseSource.data),
      };
      const hist = renderPhotoProToCanvas(createMockCanvasFromBuffer(buf), withLayer, new Map(), {
        bypassAdjustment: false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
      });
      expect(hist).not.toBeNull();
      expect(countChangedPixels(baselinePixels, buf.data)).toBeGreaterThan(20);
    }

    // Tauri プレビュー合成経路でもスマートフィルターがライブ適用される
    photoProActions.clearSmartFilters(withLayer.id);
    photoProActions.addSmartFilter("gradient_map", withLayer.id, "tauri-gm");
    const tauriBuf: PixelBufferLike = {
      width: baseSource.width,
      height: baseSource.height,
      data: new Uint8ClampedArray(baseSource.data),
    };
    const fakePreviewImg = {
      complete: true,
      naturalWidth: 640,
      naturalHeight: 480,
    } as unknown as HTMLImageElement;

    const tauriHist = renderPhotoProToCanvas(
      createMockCanvasFromBuffer(tauriBuf),
      withLayer,
      new Map(),
      {
        bypassAdjustment: false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
        isTauriMode: true,
        tauriPreviewImage: fakePreviewImg,
      },
    );
    expect(tauriHist).not.toBeNull();
    expect(countChangedPixels(baselinePixels, tauriBuf.data)).toBeGreaterThan(400);

    // applySmartFiltersToImageData 単体ヘルパもピクセル反映とヒストグラム算出を両立する
    const directBuf: PixelBufferLike = {
      width: baseSource.width,
      height: baseSource.height,
      data: new Uint8ClampedArray(baseSource.data),
    };
    const directHist = applySmartFiltersToImageData(
      directBuf,
      resolveProjectSmartFilters(getPhotoProState(), withLayer.id),
    );
    expect(directHist.maxCount).toBeGreaterThan(0);
    expect(directBuf.data).toEqual(tauriBuf.data);
  });

  it("シナリオ 3: PhotoInspector 上部切替ピルバーに「フィルター」ピルが並び、photoProStore のスタック＆バイパス状態と SmartFiltersPanel が直結して描画される", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "PhotoInspector_SmartFilters_Wire",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "ポートレート主役",
      kind: "image",
      sourcePath: "/samples/portrait.jpg",
    });
    const studio = buildMockStudioController(project);

    // 1. 初期状態：基本色調のみ展開しつつ、上部ピルバーに「フィルター」ピルと折りたたみセクションが揃う
    const initialHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    expect(initialHtml).toContain('data-testid="photo-inspector-section-pills"');
    expect(initialHtml).toContain('data-inspector-pill="filters"');
    expect(initialHtml).toContain(">フィルター<");
    expect(initialHtml).toContain('data-testid="photo-inspector-filters-section"');
    expect(initialHtml).toContain('data-testid="photo-filters-toggle"');
    assertToggleExpandedState(initialHtml, "photo-grade-toggle", true);
    assertToggleExpandedState(initialHtml, "photo-filters-toggle", false);
    expect(initialHtml).not.toContain('data-testid="photo-filters-modified-dot"');

    // 2. 「フィルター」セクションを選択すると基本色調が閉じ、SmartFiltersPanel が展開表示される
    const filtersOpenHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "filters" }),
    );
    assertToggleExpandedState(filtersOpenHtml, "photo-grade-toggle", false);
    assertToggleExpandedState(filtersOpenHtml, "photo-filters-toggle", true);
    expect(filtersOpenHtml).toContain('data-testid="smart-filters-panel"');
    expect(filtersOpenHtml).toContain("スマートフィルター");
    expect(filtersOpenHtml).toContain("ポートレート主役");
    expect(filtersOpenHtml).toContain("＋フィルター追加");
    expect(filtersOpenHtml).toContain('data-testid="smart-filters-empty"');

    // 3. photoProStore へ周辺減光＆グラデーションマップを追加すると、インスペクタの変更ドット・件数バッジ・各カードが即時連動する
    photoProActions.addSmartFilter("vignette", project.id, "ui-vig-1");
    photoProActions.addSmartFilter("gradient_map", project.id, "ui-gm-1");

    const stackedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "filters" }),
    );
    expect(stackedHtml).toContain('data-testid="photo-filters-modified-dot"');
    expect(stackedHtml).toContain('data-testid="photo-filters-badge"');
    expect(stackedHtml).toContain("2/2");
    expect(stackedHtml).toContain('data-smart-filter-card="ui-vig-1"');
    expect(stackedHtml).toContain('data-smart-filter-card="ui-gm-1"');
    expect(stackedHtml).toContain("周辺減光");
    expect(stackedHtml).toContain("グラデーションマップ");
    expect(stackedHtml).toContain("ハイライト保護");
    for (const preset of GRADIENT_MAP_PRESETS) {
      expect(stackedHtml).toContain(`data-gradient-preset="${preset.id}"`);
    }

    // 4. 全体バイパスをオンにすると変更ドットが消え、バイパスバッジ・警告バナーが即時表示される
    photoProActions.setSmartFilterBypass(true, project.id);
    const bypassedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "filters" }),
    );
    expect(bypassedHtml).not.toContain('data-testid="photo-filters-modified-dot"');
    expect(bypassedHtml).toContain("バイパス中");
    expect(bypassedHtml).toContain('data-testid="smart-filters-bypass-banner"');

    // 5. initialFiltersOpen=false 指定時はパネル DOM が未マウントで軽量に折りたたまれる
    const unmountedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialFiltersOpen: false }),
    );
    assertToggleExpandedState(unmountedHtml, "photo-filters-toggle", false);
    expect(unmountedHtml).not.toContain('data-testid="smart-filters-panel"');
  });
});
