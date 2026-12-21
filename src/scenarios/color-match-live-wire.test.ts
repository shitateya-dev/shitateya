import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  getBuiltinReferenceShots,
  type ReferenceShotProfile,
} from "../features/color/ColorMatchWipePanel";
import {
  clipColorMatchActions,
  getClipColorMatchStoreState,
  resolveClipColorMatchWipe,
} from "../features/color/clipColorMatchStore";
import {
  analyzeShotColorStats,
  applyShotColorMatchToRgbaBuffer,
  applyWhiteBalanceToRgbaBuffer,
  buildColorMatchTestPlate,
  formatSignedColorDelta,
} from "../features/color/colorMatchEngine";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import {
  applyColorMatchWipeToImageData,
  type PixelBufferLike,
  renderPhotoProToCanvas,
} from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  photoProActions,
  resolveProjectColorMatchWipe,
} from "../features/photo/photoProStore";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildWarmCastTestBuffer(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      // Neutral gray scene lit by strong tungsten cast (R >> G > B)
      const base = 95 + ((x * 9 + y * 13) % 70);
      data[idx] = Math.min(255, Math.round(base * 1.32));
      data[idx + 1] = Math.min(255, Math.round(base * 0.96));
      data[idx + 2] = Math.min(255, Math.round(base * 0.56));
      data[idx + 3] = (x + y) % 7 === 0 ? 200 : 255;
    }
  }
  return { width, height, data };
}

function buildCoolReferenceProfile(): ReferenceShotProfile {
  const plate = buildColorMatchTestPlate(24, 16, "cool-cinema");
  return {
    id: "custom-cool-cinema-ref",
    label: "夜景クール基準カット",
    source: "capture",
    stats: analyzeShotColorStats(plate.data),
    previewRgba: plate,
  };
}

function measureChannelCast(rgba: Uint8ClampedArray): number {
  const count = Math.floor(rgba.length / 4);
  let sumR = 0;
  let sumB = 0;
  for (let i = 0; i < count; i += 1) {
    const o = i * 4;
    sumR += rgba[o];
    sumB += rgba[o + 2];
  }
  return Math.abs(sumR / count - sumB / count);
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
      version: "0.0.11",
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
  clipColorMatchActions.resetClipColorMatchState();
  restoreLocalStorage();
});

describe("Issue #184 第2弾: Photo インスペクタ・ライブ描画・タイムライン色補正画面への色合わせ＆分割比較ワイプ接続シナリオ", () => {
  it("シナリオ 1: 自動ホワイトバランスと基準カット色合わせを適用すると photoProStore へプロジェクト単位で永続化され、photoProRenderer の描画画素が強度 0%→50%→100% に比例して変化しバイパス／リセットで元画素へ戻る", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseA = await client.createProject({
      name: "Photo_ColorMatch_Live_A",
      canvas: { width: 640, height: 480, fps: 30, backgroundHex: "#141518" },
    });
    const projectA = await client.addLayer({
      projectId: baseA.id,
      name: "室内カットA",
      kind: "image",
      sourcePath: "/samples/indoor_warm.jpg",
    });
    const projectB = await client.createProject({
      name: "Photo_ColorMatch_Live_B",
      canvas: { width: 640, height: 480, fps: 30, backgroundHex: "#141518" },
    });

    const source = buildWarmCastTestBuffer(20, 14);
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

    // 1. 未補正ベースライン画素を採取
    const { buf: baselineBuf, hist: baselineHist } = renderWithStore(projectA);
    expect(baselineHist).not.toBeNull();
    const baselinePixels = new Uint8ClampedArray(baselineBuf.data);
    const baselineCast = measureChannelCast(baselinePixels);
    expect(baselineCast).toBeGreaterThan(75);

    // 2. プロジェクト A で自動ホワイトバランス（全体解析）を実行（プロジェクト B には影響しない）
    const wbState = photoProActions.runAutoWhiteBalance(baselinePixels, "gray-world", {
      projectId: projectA.id,
    });
    expect(wbState.whiteBalanceEnabled).toBe(true);
    expect(wbState.whiteBalanceMode).toBe("gray-world");
    expect(wbState.whiteBalance.temperatureDelta).toBeLessThan(0);
    expect(resolveProjectColorMatchWipe(getPhotoProState(), projectB.id).whiteBalanceMode).toBe(
      "none",
    );

    // 強度 0% → 50% → 100% に比例して photoProRenderer の出力画素が中立方向へ変化
    photoProActions.setWhiteBalanceStrength(0, projectA.id);
    const { buf: wbAt0 } = renderWithStore(projectA);
    expect(wbAt0.data).toEqual(baselinePixels);

    photoProActions.setWhiteBalanceStrength(0.5, projectA.id);
    const { buf: wbAt50 } = renderWithStore(projectA);
    const expectedWb50 = applyWhiteBalanceToRgbaBuffer(baselinePixels, wbState.whiteBalance, 0.5);
    expect(wbAt50.data).toEqual(expectedWb50);

    photoProActions.setWhiteBalanceStrength(1, projectA.id);
    const { buf: wbAt100, hist: wbHist100 } = renderWithStore(projectA);
    const expectedWb100 = applyWhiteBalanceToRgbaBuffer(baselinePixels, wbState.whiteBalance, 1);
    expect(wbAt100.data).toEqual(expectedWb100);
    expect(wbHist100?.meanRgb).not.toEqual(baselineHist?.meanRgb);

    const castAt50 = measureChannelCast(wbAt50.data);
    const castAt100 = measureChannelCast(wbAt100.data);
    expect(castAt100).toBeLessThan(baselineCast * 0.2);
    expect(castAt50).toBeLessThan(baselineCast);
    expect(castAt50).toBeGreaterThan(castAt100);
    // アルファチャネルはそのまま保持される
    expect(wbAt100.data[3]).toBe(baselinePixels[3]);

    // 3. 基準カット（夜景クール）を登録して Reinhard CIE Lab ショットカラーマッチを 0% → 50% → 100% 検証
    photoProActions.setWhiteBalanceEnabled(false, projectA.id);
    const coolRef = buildCoolReferenceProfile();
    photoProActions.setReferenceShot(coolRef, projectA.id);
    expect(resolveProjectColorMatchWipe(getPhotoProState(), projectA.id).matchEnabled).toBe(true);

    const baseStats = analyzeShotColorStats(baselinePixels);
    const refStats = coolRef.stats;

    photoProActions.setShotMatchStrength(0, projectA.id);
    const { buf: matchAt0 } = renderWithStore(projectA);
    expect(matchAt0.data).toEqual(baselinePixels);

    photoProActions.setShotMatchStrength(0.5, projectA.id);
    const { buf: matchAt50 } = renderWithStore(projectA);
    expect(matchAt50.data).toEqual(applyShotColorMatchToRgbaBuffer(baselinePixels, refStats, 0.5));

    photoProActions.setShotMatchStrength(1, projectA.id);
    const { buf: matchAt100 } = renderWithStore(projectA);
    expect(matchAt100.data).toEqual(applyShotColorMatchToRgbaBuffer(baselinePixels, refStats, 1));

    const distB0 = Math.abs(baseStats.meanB - refStats.meanB);
    const distB50 = Math.abs(analyzeShotColorStats(matchAt50.data).meanB - refStats.meanB);
    const distB100 = Math.abs(analyzeShotColorStats(matchAt100.data).meanB - refStats.meanB);
    expect(distB100).toBeLessThan(distB50);
    expect(distB50).toBeLessThan(distB0);

    // Tauri プレビュー合成経路でも同一の色合わせ結果になる
    const { buf: tauriMatch100 } = renderWithStore(projectA, { isTauriMode: true });
    expect(tauriMatch100.data).toEqual(matchAt100.data);

    // 4. バイパス（ストア単位 / 全体 bypassAdjustment）で元画素へ即座に戻り、設定自体は保持される
    photoProActions.setColorMatchWipeBypass(true, projectA.id);
    const { buf: bypassedBuf } = renderWithStore(projectA);
    expect(bypassedBuf.data).toEqual(baselinePixels);

    photoProActions.setColorMatchWipeBypass(false, projectA.id);
    const { buf: globalBypassBuf } = renderWithStore(projectA, { bypassAdjustment: true });
    expect(globalBypassBuf.data).toEqual(baselinePixels);

    // 5. localStorage へ永続化され、再読込（ハイドレーション）後も WB・基準カット Lab 統計・強度が復元される
    photoProActions.setWhiteBalanceEnabled(true, projectA.id);
    expect(storage.getItem("shitateya.photo.colorMatchWipe.v1")).not.toBeNull();
    photoProActions.resetPhotoProState({ clearStorage: false });
    expect(resolveProjectColorMatchWipe(getPhotoProState(), projectA.id).referenceShot).toBeNull();
    photoProActions.hydrateColorMatchWipeFromStorage();

    const restored = resolveProjectColorMatchWipe(getPhotoProState(), projectA.id);
    expect(restored.whiteBalanceEnabled).toBe(true);
    expect(restored.whiteBalanceMode).toBe("gray-world");
    expect(restored.whiteBalance.temperatureDelta).toBe(wbState.whiteBalance.temperatureDelta);
    expect(restored.referenceShot?.label).toBe("夜景クール基準カット");
    expect(restored.referenceShot?.stats.meanB).toBeCloseTo(refStats.meanB, 5);
    expect(restored.matchEnabled).toBe(true);
    expect(restored.matchStrength).toBe(1);

    // リセットすると初期状態へ戻り描画画素も完全に元へ戻る
    photoProActions.resetColorMatchWipe(projectA.id);
    const { buf: afterResetBuf } = renderWithStore(projectA);
    expect(afterResetBuf.data).toEqual(baselinePixels);
  });

  it("シナリオ 2: 分割比較ワイプ（50%・左右／上下）を有効にすると片側が未補正の補正前画素・もう片側が補正後画素として描画され、PhotoInspector の「色合わせ」ピルと折りたたみ画面へ即時連動する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "PhotoInspector_ColorMatch_Wipe",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "商品カット",
      kind: "image",
      sourcePath: "/samples/product_warm.jpg",
    });
    const studio = buildMockStudioController(project);

    const source = buildWarmCastTestBuffer(20, 12);
    const renderCurrent = () => {
      const buf: PixelBufferLike = {
        width: source.width,
        height: source.height,
        data: new Uint8ClampedArray(source.data),
      };
      renderPhotoProToCanvas(createMockCanvasFromBuffer(buf), project, new Map(), {
        bypassAdjustment: false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
      });
      return buf;
    };

    const baseline = new Uint8ClampedArray(renderCurrent().data);

    // Auto WB + 内蔵基準カット（夕景ウォーム）を適用したフル補正後画素を取得
    const builtinPresets = getBuiltinReferenceShots();
    const goldenPreset = builtinPresets[1];
    expect(goldenPreset).toBeDefined();

    photoProActions.runAutoWhiteBalance(baseline, "gray-world", { projectId: project.id });
    photoProActions.setReferenceShot(goldenPreset, project.id);
    photoProActions.setShotMatchStrength(0.8, project.id);
    const fullGraded = new Uint8ClampedArray(renderCurrent().data);
    expect(fullGraded).not.toEqual(baseline);

    // 1. 左右分割ワイプ（vertical, 50%）：x < 10 が未補正の元画素、x >= 10 が補正後画素
    photoProActions.updateColorMatchWipeSettings(
      {
        wipeEnabled: true,
        wipePositionPct: 50,
        wipeOrientation: "vertical",
        wipeCompareMode: "before-after",
      },
      project.id,
    );
    const vertWipeBuf = renderCurrent();
    const splitX = Math.round(0.5 * source.width);
    for (let y = 0; y < source.height; y += 1) {
      for (let x = 0; x < source.width; x += 1) {
        const o = (y * source.width + x) * 4;
        const expectedSrc = x < splitX ? baseline : fullGraded;
        expect([vertWipeBuf.data[o], vertWipeBuf.data[o + 1], vertWipeBuf.data[o + 2]]).toEqual([
          expectedSrc[o],
          expectedSrc[o + 1],
          expectedSrc[o + 2],
        ]);
      }
    }

    // 2. 上下分割ワイプ（horizontal, 50%）：y < 6 が未補正の元画素、y >= 6 が補正後画素
    photoProActions.updateColorMatchWipeSettings(
      {
        wipeEnabled: true,
        wipePositionPct: 50,
        wipeOrientation: "horizontal",
        wipeCompareMode: "before-after",
      },
      project.id,
    );
    const horizWipeBuf = renderCurrent();
    const splitY = Math.round(0.5 * source.height);
    for (let y = 0; y < source.height; y += 1) {
      for (let x = 0; x < source.width; x += 1) {
        const o = (y * source.width + x) * 4;
        const expectedSrc = y < splitY ? baseline : fullGraded;
        expect([horizWipeBuf.data[o], horizWipeBuf.data[o + 1], horizWipeBuf.data[o + 2]]).toEqual([
          expectedSrc[o],
          expectedSrc[o + 1],
          expectedSrc[o + 2],
        ]);
      }
    }

    // applyColorMatchWipeToImageData 単体ヘルパも同一結果を返す
    const directBuf: PixelBufferLike = {
      width: source.width,
      height: source.height,
      data: new Uint8ClampedArray(baseline),
    };
    const activeState = resolveProjectColorMatchWipe(getPhotoProState(), project.id);
    const directHist = applyColorMatchWipeToImageData(directBuf, activeState);
    expect(directHist.maxCount).toBeGreaterThan(0);
    expect(directBuf.data).toEqual(horizWipeBuf.data);

    // 3. PhotoInspector 上部ピルバーの「色合わせ」ピル・折りたたみ・展開表示を検証
    const defaultOpenHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    expect(defaultOpenHtml).toContain('data-inspector-pill="colorMatch"');
    expect(defaultOpenHtml).toContain(">色合わせ<");
    expect(defaultOpenHtml).toContain('data-testid="photo-inspector-color-match-section"');
    assertToggleExpandedState(defaultOpenHtml, "photo-grade-toggle", true);
    assertToggleExpandedState(defaultOpenHtml, "photo-color-match-toggle", false);
    expect(defaultOpenHtml).toContain('data-testid="photo-color-match-modified-dot"');
    expect(defaultOpenHtml).toContain('data-testid="photo-color-match-badge"');

    const colorMatchOpenHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "colorMatch" }),
    );
    assertToggleExpandedState(colorMatchOpenHtml, "photo-color-match-toggle", true);
    expect(colorMatchOpenHtml).toContain('data-testid="color-match-wipe-panel"');
    expect(colorMatchOpenHtml).toContain(
      `色温度 ${formatSignedColorDelta(activeState.whiteBalance.temperatureDelta)} / 色かぶり ${formatSignedColorDelta(activeState.whiteBalance.tintDelta)}`,
    );
    expect(colorMatchOpenHtml).toContain(goldenPreset.label);
    expect(colorMatchOpenHtml).toContain('data-testid="wipe-divider-overlay"');
    expect(colorMatchOpenHtml).toContain('data-orientation="horizontal"');

    // 4. バイパス時は変更ドットが消え「バイパス中」が表示される
    photoProActions.setColorMatchWipeBypass(true, project.id);
    const bypassedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "colorMatch" }),
    );
    expect(bypassedHtml).not.toContain('data-testid="photo-color-match-modified-dot"');
    expect(bypassedHtml).toContain("バイパス中");

    // 5. initialColorMatchOpen=false 指定時は未マウントのまま軽量に折りたたまれる
    const unmountedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialColorMatchOpen: false }),
    );
    assertToggleExpandedState(unmountedHtml, "photo-color-match-toggle", false);
    expect(unmountedHtml).not.toContain('data-testid="color-match-wipe-panel"');
  });

  it("シナリオ 3: Timeline の ColorWheelsPanel でクリップごとに自動 WB・基準カット色合わせ・分割比較ワイプ状態が独立保持され、クリップ切替と再読込後も復元される", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Timeline_ColorMatch_PerClip",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/interview_a.mp4", "/media/outdoor_b.mp4"],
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

    const v1Track = timeline.tracks.find((track) => track.id === "v1");
    const clipA = v1Track?.clips[0] ?? null;
    const clipB = v1Track?.clips[1] ?? null;
    expect(clipA).not.toBeNull();
    expect(clipB).not.toBeNull();
    if (!clipA || !clipB) return;

    const presets = getBuiltinReferenceShots();
    const warmSource = buildWarmCastTestBuffer(16, 12);

    // 1. クリップ A に全体自動 WB (70%) + 夕景ウォーム (60%) + 左右分割ワイプ 40%
    clipColorMatchActions.runClipAutoWhiteBalance(clipA.id, warmSource.data, "gray-world");
    clipColorMatchActions.setClipWhiteBalanceStrength(clipA.id, 0.7);
    clipColorMatchActions.setClipReferenceShot(clipA.id, presets[1]);
    clipColorMatchActions.setClipMatchStrength(clipA.id, 0.6);
    clipColorMatchActions.updateClipWipeSettings(clipA.id, {
      wipeEnabled: true,
      wipePositionPct: 40,
      wipeOrientation: "vertical",
    });

    // 2. クリップ B に白点指定 WB + 夜景クール (90%) + 上下分割ワイプ 75%
    clipColorMatchActions.runClipAutoWhiteBalance(
      clipB.id,
      warmSource.data,
      "white-point",
      [180, 215, 175],
    );
    clipColorMatchActions.setClipReferenceShot(clipB.id, presets[2]);
    clipColorMatchActions.setClipMatchStrength(clipB.id, 0.9);
    clipColorMatchActions.updateClipWipeSettings(clipB.id, {
      wipeEnabled: true,
      wipePositionPct: 75,
      wipeOrientation: "horizontal",
    });

    const studioA = buildMockStudioController(added.project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
    });
    const studioB = buildMockStudioController(added.project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: clipB.id,
    });

    // 3. TimelineInspector（カラータブ）経由でクリップ A → クリップ B → クリップ A と切り替えても状態が混線しない
    const clipAHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: studioA, initialTab: "color" }),
    );
    expect(clipAHtml).toContain('data-testid="timeline-color-match-section"');
    expect(clipAHtml).toContain('data-testid="timeline-color-match-modified-dot"');
    expect(clipAHtml).toContain('data-testid="timeline-color-match-badge"');
    expect(clipAHtml).toContain("WB 70% / 一致 60% / ワイプ 40%");
    expect(clipAHtml).toContain(presets[1].label);
    expect(clipAHtml).toContain('data-orientation="vertical"');

    const clipBHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, { studio: studioB, selectedClip: clipB }),
    );
    expect(clipBHtml).toContain("WB 100% / 一致 90% / ワイプ 75%");
    expect(clipBHtml).toContain(presets[2].label);
    expect(clipBHtml).toContain('data-orientation="horizontal"');

    // クリップ A へ戻すとクリップ A 固有の色合わせ・ワイプ状態がそのまま維持されている
    const backToClipAHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, { studio: studioA, selectedClip: clipA }),
    );
    expect(backToClipAHtml).toContain("WB 70% / 一致 60% / ワイプ 40%");
    expect(backToClipAHtml).toContain(presets[1].label);

    // 折りたたみ指定 (initialColorMatchOpen=false) で軽量に折りたためる
    const collapsedHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, {
        studio: studioA,
        selectedClip: clipA,
        initialColorMatchOpen: false,
      }),
    );
    assertToggleExpandedState(collapsedHtml, "timeline-color-match-toggle", false);
    expect(collapsedHtml).not.toContain('data-testid="color-match-wipe-panel"');

    // 4. クリップ A をバイパスしてもクリップ B の状態には影響しない
    clipColorMatchActions.setClipColorMatchBypass(clipA.id, true);
    const bypassedAHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, { studio: studioA, selectedClip: clipA }),
    );
    expect(bypassedAHtml).not.toContain('data-testid="timeline-color-match-modified-dot"');
    expect(bypassedAHtml).toContain("バイパス中");
    expect(resolveClipColorMatchWipe(getClipColorMatchStoreState(), clipB.id).bypassed).toBe(false);

    // 5. localStorage 永続化と再ハイドレーション後に両クリップの設定とプリセット previewRgba が復元される
    expect(storage.getItem("shitateya.timeline.clipColorMatch.v1")).not.toBeNull();
    clipColorMatchActions.resetClipColorMatchState({ clearStorage: false });
    expect(
      resolveClipColorMatchWipe(getClipColorMatchStoreState(), clipA.id).referenceShot,
    ).toBeNull();
    clipColorMatchActions.hydrateFromStorage();

    const restoredA = resolveClipColorMatchWipe(getClipColorMatchStoreState(), clipA.id);
    const restoredB = resolveClipColorMatchWipe(getClipColorMatchStoreState(), clipB.id);
    expect(restoredA.whiteBalanceMode).toBe("gray-world");
    expect(restoredA.whiteBalanceStrength).toBe(0.7);
    expect(restoredA.referenceShot?.id).toBe(presets[1].id);
    expect(restoredA.referenceShot?.previewRgba).toBeDefined();
    expect(restoredA.wipePositionPct).toBe(40);
    expect(restoredA.bypassed).toBe(true);

    expect(restoredB.whiteBalanceMode).toBe("white-point");
    expect(restoredB.referenceShot?.id).toBe(presets[2].id);
    expect(restoredB.matchStrength).toBe(0.9);
    expect(restoredB.wipeOrientation).toBe("horizontal");
    expect(restoredB.wipePositionPct).toBe(75);
    expect(restoredB.bypassed).toBe(false);
  });
});
