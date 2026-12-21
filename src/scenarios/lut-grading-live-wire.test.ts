import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  clipLutActions,
  getClipLutStoreState,
  resolveClipActiveLut,
  resolveClipLutGrading,
} from "../features/color/clipLutStore";
import {
  applyLutToRgbaBuffer,
  getStudioLutById,
  parseCubeLut,
} from "../features/color/lutCubeEngine";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import {
  applyLutToImageData,
  type PixelBufferLike,
  renderPhotoProToCanvas,
} from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  photoProActions,
  resolveProjectActiveLut,
  resolveProjectLutGrading,
} from "../features/photo/photoProStore";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

/**
 * Valid 2x2x2 `.cube` 3D LUT that maps:
 *   outR = r * 0.5 + 0.5
 *   outG = b
 *   outB = g * 0.5
 */
const SAMPLE_CUSTOM_CUBE = `
TITLE "Brand Cinema Look"
DOMAIN_MIN 0.0 0.0 0.0
DOMAIN_MAX 1.0 1.0 1.0
LUT_3D_SIZE 2

0.500000 0.000000 0.000000
1.000000 0.000000 0.000000
0.500000 0.000000 0.500000
1.000000 0.000000 0.500000
0.500000 1.000000 0.000000
1.000000 1.000000 0.000000
0.500000 1.000000 0.500000
1.000000 1.000000 0.500000
`;

const MALFORMED_CUBE_NON_NUMERIC = `TITLE "Broken Look"
LUT_3D_SIZE 2
0.0 0.0 0.0
0.1 invalid_rgb 0.3
`;

function createColorTestBuffer(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      data[idx] = Math.round((x / Math.max(1, width - 1)) * 220) + 20;
      data[idx + 1] = Math.round((y / Math.max(1, height - 1)) * 200) + 30;
      data[idx + 2] = Math.round(((width - 1 - x) / Math.max(1, width - 1)) * 180) + 40;
      data[idx + 3] = (x + y) % 5 === 0 ? 180 : 255;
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

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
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
}

function assertToggleExpandedState(html: string, testId: string, expected: boolean): void {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`data-testid="${escaped}"[^>]*aria-expanded="${String(expected)}"`);
  expect(html).toMatch(pattern);
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize | null = null,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.10",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: timeline ? "timeline" : "photo",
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

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function installMockLocalStorage(): Storage {
  const mem = createMemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: mem,
    configurable: true,
    writable: true,
  });
  return mem;
}

function restoreLocalStorage(): void {
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  clipLutActions.resetClipLutState();
  restoreLocalStorage();
});

describe("Issue #164 第2弾: Photo スタジオ ＆ タイムライン色補正画面への 3D LUT (.cube) ライブ配線シナリオ", () => {
  it("シナリオ 1: Photo で内蔵 LUT 選択や .cube 読み込みを行うと photoProStore が更新され、photoProRenderer が 0%・50%・100% で比例色変換しバイパスで即座に元画素へ戻る", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseA = await client.createProject({
      name: "Photo_LUT_Live_A",
      canvas: { width: 640, height: 480, fps: 30, backgroundHex: "#141518" },
    });
    const projectA = await client.addLayer({
      projectId: baseA.id,
      name: "シネマカット",
      kind: "image",
      sourcePath: "/samples/cinema_cut.jpg",
    });
    const projectB = await client.createProject({
      name: "Photo_LUT_Live_B",
      canvas: { width: 640, height: 480, fps: 30, backgroundHex: "#141518" },
    });

    const source = createColorTestBuffer(16, 12);
    const renderWithStore = (
      project: ProjectSnapshotDto_Serialize,
      extra?: { bypassAdjustment?: boolean; isTauriMode?: boolean },
    ) => {
      const buf: PixelBufferLike = {
        width: source.width,
        height: source.height,
        data: new Uint8ClampedArray(source.data),
      };
      const fakePreviewImg = extra?.isTauriMode
        ? ({
            complete: true,
            naturalWidth: 640,
            naturalHeight: 480,
          } as unknown as HTMLImageElement)
        : null;
      const hist = renderPhotoProToCanvas(createMockCanvasFromBuffer(buf), project, new Map(), {
        bypassAdjustment: extra?.bypassAdjustment ?? false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
        isTauriMode: extra?.isTauriMode ?? false,
        tauriPreviewImage: fakePreviewImg,
      });
      return { buf, hist };
    };

    // 1. LUT 未適用時のベースライン出力を採取
    const { buf: baselineBuf, hist: baselineHist } = renderWithStore(projectA);
    expect(baselineHist).not.toBeNull();
    const baselinePixels = new Uint8ClampedArray(baselineBuf.data);

    // 2. 内蔵 LUT（モノクローム ノワール）をプロジェクト A へ選択（プロジェクト B は無影響）
    photoProActions.selectLut("monochrome-noir", projectA.id);
    expect(resolveProjectLutGrading(getPhotoProState(), projectA.id)).toEqual({
      selectedLutId: "monochrome-noir",
      intensity: 1,
      bypassed: false,
    });
    expect(resolveProjectLutGrading(getPhotoProState(), projectB.id).selectedLutId).toBeNull();

    const noirLut = getStudioLutById("monochrome-noir");
    expect(noirLut).not.toBeNull();
    if (!noirLut) return;

    // 0%・50%・100% で photoProRenderer の出力画素が正確に比例変換される
    photoProActions.setLutIntensity(0, projectA.id);
    const { buf: noirAt0 } = renderWithStore(projectA);
    expect(noirAt0.data).toEqual(baselinePixels);

    photoProActions.setLutIntensity(0.5, projectA.id);
    const { buf: noirAt50 } = renderWithStore(projectA);
    const expectedNoir50 = applyLutToRgbaBuffer(baselinePixels, noirLut, 0.5);
    expect(noirAt50.data).toEqual(expectedNoir50);

    photoProActions.setLutIntensity(1, projectA.id);
    const { buf: noirAt100, hist: noirHist100 } = renderWithStore(projectA);
    const expectedNoir100 = applyLutToRgbaBuffer(baselinePixels, noirLut, 1);
    expect(noirAt100.data).toEqual(expectedNoir100);
    expect(noirHist100?.meanRgb).not.toEqual(baselineHist?.meanRgb);
    // 100% モノクローム ノワールでは全ピクセルが無彩色 (R === G === B) になる
    for (let i = 0; i < noirAt100.data.length; i += 4) {
      expect(noirAt100.data[i]).toBe(noirAt100.data[i + 1]);
      expect(noirAt100.data[i + 1]).toBe(noirAt100.data[i + 2]);
      expect(noirAt100.data[i + 3]).toBe(baselinePixels[i + 3]);
    }

    // 3. バイパスをオンにすると LUT 選択・強度を保持したまま元画素へ即座に戻る
    photoProActions.setLutBypass(true, projectA.id);
    expect(resolveProjectActiveLut(getPhotoProState(), projectA.id)).toBeNull();
    const { buf: noirBypassed } = renderWithStore(projectA);
    expect(noirBypassed.data).toEqual(baselinePixels);

    // 4. カスタム .cube ファイルを読み込み、0%・50%・100% 適用と Tauri 合成経路・前後比較バイパスを検証
    const imported = photoProActions.importCustomLutText(
      SAMPLE_CUSTOM_CUBE,
      "brand-cinema.cube",
      projectA.id,
    );
    expect(imported.ok).toBe(true);
    expect(imported.importedLut?.title).toBe("Brand Cinema Look");
    expect(getPhotoProState().customLuts).toHaveLength(1);

    const parsedExpected = parseCubeLut(SAMPLE_CUSTOM_CUBE, { fileName: "brand-cinema.cube" });
    expect(parsedExpected.ok).toBe(true);
    if (!parsedExpected.ok) return;

    photoProActions.setLutIntensity(0.5, projectA.id);
    const { buf: customAt50 } = renderWithStore(projectA);
    expect(customAt50.data).toEqual(applyLutToRgbaBuffer(baselinePixels, parsedExpected.lut, 0.5));

    photoProActions.setLutIntensity(1, projectA.id);
    const { buf: customAt100 } = renderWithStore(projectA);
    expect(customAt100.data).toEqual(applyLutToRgbaBuffer(baselinePixels, parsedExpected.lut, 1));

    // Tauri プレビュー合成経路でも同一のカスタム LUT がライブ反映される
    const { buf: tauriAt100 } = renderWithStore(projectA, { isTauriMode: true });
    expect(tauriAt100.data).toEqual(customAt100.data);

    // Before/After 分割比較 (bypassAdjustment: true) では Before 側へ LUT を掛けず元画素を維持する
    const { buf: beforeCompareBuf } = renderWithStore(projectA, { bypassAdjustment: true });
    expect(beforeCompareBuf.data).toEqual(baselinePixels);

    // applyLutToImageData 単体ヘルパもヒストグラムと RGBA 変換を同期出力する
    const directBuf: PixelBufferLike = {
      width: source.width,
      height: source.height,
      data: new Uint8ClampedArray(baselinePixels),
    };
    const directHist = applyLutToImageData(directBuf, parsedExpected.lut, 0.5);
    expect(directHist.maxCount).toBeGreaterThan(0);
    expect(directBuf.data).toEqual(customAt50.data);

    // 5. localStorage へ永続化され、再読込（ハイドレーション）後もカスタム LUT と強度が復元される
    expect(storage.getItem("shitateya.photo.lutGrading.v1")).not.toBeNull();
    photoProActions.resetPhotoProState({ clearStorage: false });
    expect(getPhotoProState().customLuts).toHaveLength(0);
    photoProActions.hydrateLutFromStorage();
    expect(getPhotoProState().customLuts).toHaveLength(1);
    expect(resolveProjectLutGrading(getPhotoProState(), projectA.id)).toEqual({
      selectedLutId: imported.importedLut?.id ?? null,
      intensity: 1,
      bypassed: false,
    });
  });

  it("シナリオ 2: PhotoInspector に「LUT」ピルと折りたたみセクションが並び、選択・強度・バイパス・異常 .cube エラーが UI へ即時連動する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "PhotoInspector_LUT_Wire",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "商品カット",
      kind: "image",
      sourcePath: "/samples/product.jpg",
    });
    const studio = buildMockStudioController(project);

    // 1. 初期状態：基本色調のみ展開しつつ上部ピルバーに「LUT」ピルと折りたたみセクションが並ぶ
    const initialHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    expect(initialHtml).toContain('data-inspector-pill="lut"');
    expect(initialHtml).toContain(">LUT<");
    expect(initialHtml).toContain('data-testid="photo-inspector-lut-section"');
    assertToggleExpandedState(initialHtml, "photo-grade-toggle", true);
    assertToggleExpandedState(initialHtml, "photo-lut-toggle", false);
    expect(initialHtml).not.toContain('data-testid="photo-lut-modified-dot"');

    // 2. LUT セクションを開くと LutBrowserPanel が展開表示される
    const lutOpenHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "lut" }),
    );
    assertToggleExpandedState(lutOpenHtml, "photo-lut-toggle", true);
    expect(lutOpenHtml).toContain('data-testid="lut-browser-panel"');
    expect(lutOpenHtml).toContain("Kodak 2383 フィルム");
    expect(lutOpenHtml).toContain(".cube 読み込み");

    // 3. Kodak 2383 を 50% 強度で適用するとバッジ・変更ドット・適用後表示が即時連動する
    photoProActions.setLutGrading(
      { selectedLutId: "kodak-2383", intensity: 0.5, bypassed: false },
      project.id,
    );
    const activeHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "lut" }),
    );
    expect(activeHtml).toContain('data-testid="photo-lut-modified-dot"');
    expect(activeHtml).toContain('data-testid="photo-lut-badge"');
    expect(activeHtml).toContain(">50%<");
    expect(activeHtml).toContain("適用後 50%");

    // 4. 不正な .cube ファイルを渡しても既存の Kodak 2383 / 50% 状態は壊れず、日本語エラーが表示される
    const badImport = photoProActions.importCustomLutText(
      MALFORMED_CUBE_NON_NUMERIC,
      "broken.cube",
      project.id,
    );
    expect(badImport.ok).toBe(false);
    expect(resolveProjectLutGrading(getPhotoProState(), project.id)).toEqual({
      selectedLutId: "kodak-2383",
      intensity: 0.5,
      bypassed: false,
    });
    const errorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "lut" }),
    );
    expect(errorHtml).toContain('data-testid="lut-import-error"');
    expect(errorHtml).toContain("4行目");
    expect(errorHtml).toContain("Kodak 2383 フィルム");

    // 5. バイパスをオンにすると変更ドットが消え、バイパス表示へ切り替わる
    photoProActions.setLutBypass(true, project.id);
    const bypassedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "lut" }),
    );
    expect(bypassedHtml).not.toContain('data-testid="photo-lut-modified-dot"');
    expect(bypassedHtml).toContain("バイパス中");

    // 6. initialLutOpen=false 指定時は LutBrowserPanel が未マウントのまま軽量に折りたたまれる
    const unmountedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialLutOpen: false }),
    );
    assertToggleExpandedState(unmountedHtml, "photo-lut-toggle", false);
    expect(unmountedHtml).not.toContain('data-testid="lut-browser-panel"');
  });

  it("シナリオ 3: Timeline の ColorWheelsPanel でクリップごとに LUT 選択・強度・バイパスが永続化され、異常 .cube 指定時も既存グレーディングを壊さず日本語エラーを案内する", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Timeline_LUT_PerClip_Wire",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/interview_cut.mp4", "/media/night_broll.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: added.addedAssets.map((asset) => ({
        assetId: asset.id,
        name: asset.name,
        durationMs: 4000,
      })),
    });

    const v1Track = timeline.tracks.find((t) => t.id === "v1");
    const clipA = v1Track?.clips[0] ?? null;
    const clipB = v1Track?.clips[1] ?? null;
    expect(clipA).not.toBeNull();
    expect(clipB).not.toBeNull();
    if (!clipA || !clipB) return;

    // 1. クリップ A に Kodak 2383 (65%)、クリップ B にカスタム .cube (40%) を設定
    clipLutActions.setClipLutGrading(clipA.id, {
      selectedLutId: "kodak-2383",
      intensity: 0.65,
      bypassed: false,
    });
    const importedB = clipLutActions.importClipCubeText(
      clipB.id,
      SAMPLE_CUSTOM_CUBE,
      "brand-night.cube",
    );
    expect(importedB.ok).toBe(true);
    expect(importedB.importedLut).toBeDefined();
    clipLutActions.setClipLutIntensity(clipB.id, 0.4);

    // 2. クリップ A → クリップ B → クリップ A と切り替えても各クリップ固有の LUT と強度が保持される
    const studioA = buildMockStudioController(added.project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
    });
    const studioB = buildMockStudioController(added.project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: clipB.id,
    });

    const clipAHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: studioA, initialTab: "color" }),
    );
    expect(clipAHtml).toContain('data-testid="timeline-color-lut-section"');
    expect(clipAHtml).toContain('data-testid="timeline-lut-modified-dot"');
    expect(clipAHtml).toContain('data-testid="timeline-lut-badge"');
    expect(clipAHtml).toContain(">65%<");
    expect(clipAHtml).toContain("適用後 65%");
    expect(clipAHtml).toContain("Kodak 2383 フィルム");

    const clipBHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, { studio: studioB, selectedClip: clipB }),
    );
    expect(clipBHtml).toContain(">40%<");
    expect(clipBHtml).toContain("適用後 40%");
    expect(clipBHtml).toContain("Brand Cinema Look");

    // 再度クリップ A へ戻すと Kodak 2383 / 65% がそのまま維持されている
    const backToClipAHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, { studio: studioA, selectedClip: clipA }),
    );
    expect(backToClipAHtml).toContain(">65%<");
    expect(backToClipAHtml).toContain("Kodak 2383 フィルム");

    // 3. クリップ A をバイパスしてもクリップ B のアクティブ状態には影響しない
    clipLutActions.setClipLutBypass(clipA.id, true);
    expect(resolveClipActiveLut(getClipLutStoreState(), clipA.id)).toBeNull();
    expect(resolveClipActiveLut(getClipLutStoreState(), clipB.id)?.lut.title).toBe(
      "Brand Cinema Look",
    );
    const bypassedClipAHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, { studio: studioA, selectedClip: clipA }),
    );
    expect(bypassedClipAHtml).not.toContain('data-testid="timeline-lut-modified-dot"');
    expect(bypassedClipAHtml).toContain("バイパス中");

    // 4. クリップ B に不正な .cube ファイルを渡すと日本語エラーを表示しつつ既存 LUT・強度を完全に維持する
    const badResult = clipLutActions.importClipCubeText(
      clipB.id,
      MALFORMED_CUBE_NON_NUMERIC,
      "corrupt.cube",
    );
    expect(badResult.ok).toBe(false);
    expect(badResult.errorMessage).toContain("4行目");
    expect(resolveClipLutGrading(getClipLutStoreState(), clipB.id)).toEqual({
      selectedLutId: importedB.importedLut?.id ?? null,
      intensity: 0.4,
      bypassed: false,
    });
    expect(getClipLutStoreState().customLuts).toHaveLength(1);

    const clipBErrorHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, { studio: studioB, selectedClip: clipB }),
    );
    expect(clipBErrorHtml).toContain('role="alert"');
    expect(clipBErrorHtml).toContain('data-testid="lut-import-error"');
    expect(clipBErrorHtml).toContain("4行目");
    expect(clipBErrorHtml).toContain("Brand Cinema Look");
    expect(clipBErrorHtml).toContain("適用後 40%");

    // 5. localStorage 永続化と再ハイドレーションで全クリップの LUT 設定とカスタム .cube が復元される
    expect(storage.getItem("shitateya.timeline.clipLuts.v1")).not.toBeNull();
    clipLutActions.resetClipLutState({ clearStorage: false });
    expect(getClipLutStoreState().customLuts).toHaveLength(0);
    clipLutActions.hydrateFromStorage();
    expect(getClipLutStoreState().customLuts).toHaveLength(1);
    expect(resolveClipLutGrading(getClipLutStoreState(), clipA.id)).toEqual({
      selectedLutId: "kodak-2383",
      intensity: 0.65,
      bypassed: true,
    });
    expect(resolveClipLutGrading(getClipLutStoreState(), clipB.id)).toEqual({
      selectedLutId: importedB.importedLut?.id ?? null,
      intensity: 0.4,
      bypassed: false,
    });
  });
});
