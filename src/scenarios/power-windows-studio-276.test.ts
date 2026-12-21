import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import { PowerWindowPanel } from "../features/timeline/PowerWindowPanel";
import {
  applyPowerWindowPostProcessToCanvas,
  ProgramMonitor,
  resolveActivePowerWindowForFrame,
} from "../features/timeline/ProgramMonitor";
import {
  applyPowerWindowGradeToRgba,
  buildPowerWindowPresetConfig,
  createDefaultPowerWindowConfig,
  evaluatePowerWindowMask,
  POWER_WINDOW_PRESETS,
} from "../features/timeline/powerWindowEngine";
import {
  getProEditsState,
  proEditsStoreActions,
  resetProEditsState,
  resolveClipPowerWindow,
} from "../features/timeline/proEditsStore";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

interface PixelSample {
  r: number;
  g: number;
  b: number;
  a: number;
  luma: number;
}

function createUniformFrame(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const o = i * 4;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
    rgba[o + 3] = a;
  }
  return rgba;
}

function sampleNormalizedPixel(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  nx: number,
  ny: number,
): PixelSample {
  const x = Math.max(0, Math.min(width - 1, Math.floor(nx * width)));
  const y = Math.max(0, Math.min(height - 1, Math.floor(ny * height)));
  const o = (y * width + x) * 4;
  const r = rgba[o];
  const g = rgba[o + 1];
  const b = rgba[o + 2];
  const a = rgba[o + 3];
  return {
    r,
    g,
    b,
    a,
    luma: 0.2126 * r + 0.7152 * g + 0.0722 * b,
  };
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

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const firstVideoTrack = timeline.tracks.find((t) => t.kind === "video" && t.clips.length > 0);

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.13",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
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
    presetsPanelOpen: false,
    setPresetsPanelOpen: noop,
    togglePresetsPanel: noop,
    applyCreativePreset: asyncNoop,
    setTrackAudioMix: asyncNoop,
    setClipAudioMix: asyncNoop,
    setClipMuted: asyncNoop,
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
    selectedLayerId: null,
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
    playheadMs: 1200,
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
    selectedTrackId: firstVideoTrack?.id ?? "v1",
    selectedClipId: firstVideoTrack?.clips[0]?.id ?? null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: project.mediaPool,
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
    exportPhotoPsd: async () => null,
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

function createMockCanvasFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): HTMLCanvasElement {
  const imageData = { width, height, data: rgba };
  const ctx = {
    getImageData: () => imageData,
    putImageData: (next: { data: Uint8ClampedArray }) => {
      if (next.data !== rgba) {
        rgba.set(next.data);
      }
    },
  };
  return {
    width,
    height,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

describe("Issue #276: 部分色補正ウィンドウ（パワーウィンドウ）利用者シナリオ", () => {
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    resetProEditsState({ clearStorage: true });
  });

  afterEach(() => {
    resetProEditsState({ clearStorage: true });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("シナリオ 1: 人物スポットライト楕円は中央 (0.5, 0.5) を明るくし四隅 (0.05, 0.05) を無変更のまま保ち、反転時は挙動が完全に逆転する", () => {
    const width = 100;
    const height = 100;
    const baseRgb = 120;

    // 1. 人物スポットライトプリセット（楕円・非反転）を適用
    const spotlight = buildPowerWindowPresetConfig("face_spotlight");
    expect(spotlight.enabled).toBe(true);
    expect(spotlight.shape).toBe("oval");
    expect(spotlight.invert).toBe(false);

    expect(evaluatePowerWindowMask(0.5, 0.5, spotlight)).toBe(1);
    expect(evaluatePowerWindowMask(0.05, 0.05, spotlight)).toBe(0);

    const frameNormal = createUniformFrame(width, height, baseRgb, baseRgb, baseRgb);
    applyPowerWindowGradeToRgba(frameNormal, width, height, spotlight);

    const centerNormal = sampleNormalizedPixel(frameNormal, width, height, 0.5, 0.5);
    const cornerNormal = sampleNormalizedPixel(frameNormal, width, height, 0.05, 0.05);

    // 中央は明確に明るくなり、四隅は変化量 0 で完全に保護される
    expect(centerNormal.luma - baseRgb).toBeGreaterThan(20);
    expect(cornerNormal.r - baseRgb).toBe(0);
    expect(cornerNormal.g - baseRgb).toBe(0);
    expect(cornerNormal.b - baseRgb).toBe(0);
    expect(centerNormal.a).toBe(255);
    expect(cornerNormal.a).toBe(255);

    // 2. 反転 (invert: true) に切り替えると四隅が補正され、中央が無変更 (delta == 0) になる
    const spotlightInverted = { ...spotlight, invert: true };
    expect(evaluatePowerWindowMask(0.5, 0.5, spotlightInverted)).toBe(0);
    expect(evaluatePowerWindowMask(0.05, 0.05, spotlightInverted)).toBe(1);

    const frameInverted = createUniformFrame(width, height, baseRgb, baseRgb, baseRgb);
    applyPowerWindowGradeToRgba(frameInverted, width, height, spotlightInverted);

    const centerInverted = sampleNormalizedPixel(frameInverted, width, height, 0.5, 0.5);
    const cornerInverted = sampleNormalizedPixel(frameInverted, width, height, 0.05, 0.05);

    expect(centerInverted.r - baseRgb).toBe(0);
    expect(centerInverted.g - baseRgb).toBe(0);
    expect(centerInverted.b - baseRgb).toBe(0);
    expect(cornerInverted.luma - baseRgb).toBeGreaterThan(20);

    // 3. 無効時はゼロコスト早期終了で 1 ピクセルも変化しない
    const frameDisabled = createUniformFrame(width, height, baseRgb, baseRgb, baseRgb);
    applyPowerWindowGradeToRgba(frameDisabled, width, height, { ...spotlight, enabled: false });
    expect(sampleNormalizedPixel(frameDisabled, width, height, 0.5, 0.5).r).toBe(baseRgb);

    // 4. マスク範囲オーバーレイ表示時は対象外領域が視覚的に暗くティントされ、有効中心は保たれる
    const frameOverlay = createUniformFrame(width, height, baseRgb, baseRgb, baseRgb);
    applyPowerWindowGradeToRgba(frameOverlay, width, height, {
      ...spotlight,
      showMaskOverlay: true,
    });
    const centerOverlay = sampleNormalizedPixel(frameOverlay, width, height, 0.5, 0.5);
    const cornerOverlay = sampleNormalizedPixel(frameOverlay, width, height, 0.05, 0.05);
    expect(centerOverlay.luma).toBeCloseTo(centerNormal.luma, 0);
    expect(cornerOverlay.luma).toBeLessThan(baseRgb - 25);
  });

  it("シナリオ 2: 空グラデーション抑え線形ウィンドウは上部 (y=0.1) を暗くし、ぼかし帯を滑らかに遷移させて下部 (y=0.9) を無変更のまま保つ", () => {
    const width = 100;
    const height = 100;
    const baseRgb = 180;

    const skyGrad = buildPowerWindowPresetConfig("sky_gradient");
    expect(skyGrad.enabled).toBe(true);
    expect(skyGrad.shape).toBe("linear");

    const topMask = evaluatePowerWindowMask(0.5, 0.1, skyGrad);
    const upperMidMask = evaluatePowerWindowMask(0.5, 0.3, skyGrad);
    const midMask = evaluatePowerWindowMask(0.5, skyGrad.centerY, skyGrad);
    const lowerMidMask = evaluatePowerWindowMask(0.5, 0.46, skyGrad);
    const bottomMask = evaluatePowerWindowMask(0.5, 0.9, skyGrad);

    expect(topMask).toBe(1);
    expect(upperMidMask).toBeLessThan(1);
    expect(upperMidMask).toBeGreaterThan(midMask);
    expect(midMask).toBeCloseTo(0.5, 2);
    expect(lowerMidMask).toBeLessThan(midMask);
    expect(lowerMidMask).toBeGreaterThan(0);
    expect(bottomMask).toBe(0);

    // プレビューキャンバス後処理経由でフレーム全体へ適用
    const rgba = createUniformFrame(width, height, baseRgb, baseRgb, baseRgb);
    const canvas = createMockCanvasFromRgba(rgba, width, height);
    const applied = applyPowerWindowPostProcessToCanvas(canvas, skyGrad);
    expect(applied).toBe(true);

    const topPx = sampleNormalizedPixel(rgba, width, height, 0.5, 0.1);
    const midPx = sampleNormalizedPixel(rgba, width, height, 0.5, skyGrad.centerY);
    const bottomPx = sampleNormalizedPixel(rgba, width, height, 0.5, 0.9);

    // 上部は明確に暗く、中央ぼかし帯はその中間、下部は delta == 0 で完全に無変更
    expect(topPx.luma).toBeLessThan(baseRgb - 35);
    expect(midPx.luma).toBeGreaterThan(topPx.luma + 10);
    expect(midPx.luma).toBeLessThan(baseRgb - 10);
    expect(bottomPx.r - baseRgb).toBe(0);
    expect(bottomPx.g - baseRgb).toBe(0);
    expect(bottomPx.b - baseRgb).toBe(0);

    // 残り 2 プリセット（シネマ周辺減光・商品フォーカス強調）も意図どおり動作すること
    const vignette = buildPowerWindowPresetConfig("cinema_vignette");
    expect(vignette.invert).toBe(true);
    expect(evaluatePowerWindowMask(0.5, 0.5, vignette)).toBe(0);
    expect(evaluatePowerWindowMask(0.05, 0.05, vignette)).toBe(1);

    const product = buildPowerWindowPresetConfig("product_focus");
    expect(product.shape).toBe("rectangle");
    expect(evaluatePowerWindowMask(0.5, 0.5, product)).toBe(1);
    expect(evaluatePowerWindowMask(0.05, 0.05, product)).toBe(0);
  });

  it("シナリオ 3: proEditsStore がクリップごとの部分色補正を保存・再読込復元し、ColorWheelsPanel 内で純日本語・既定折りたたみ・単一リセットボタンで描画される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "部分色補正検証プロジェクト",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/interview_host.mp4", "/media/sky_broll.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [
        { assetId: added.addedAssets[0].id, name: "人物カット", durationMs: 4000 },
        { assetId: added.addedAssets[1].id, name: "空風景カット", durationMs: 4000 },
      ],
    });

    const videoTrack = timeline.tracks.find((t) => t.id === "v1");
    expect(videoTrack?.clips.length).toBe(2);
    const clipA = videoTrack?.clips[0];
    const clipB = videoTrack?.clips[1];
    expect(clipA).toBeDefined();
    expect(clipB).toBeDefined();
    if (!clipA || !clipB) return;

    // 1. クリップ A にプリセットを適用し、マスク表示を有効化して永続化
    const appliedA = proEditsStoreActions.applyPowerWindowPreset(clipA.id, "face_spotlight");
    proEditsStoreActions.setPowerWindow(clipA.id, {
      ...appliedA,
      rotationDeg: 18,
      showMaskOverlay: true,
    });

    // クリップ B は未設定のまま既定値（既存クリップを壊さない）
    expect(resolveClipPowerWindow(getProEditsState(), clipB.id)).toEqual(
      createDefaultPowerWindowConfig(),
    );

    // 2. 再読み込みシミュレーション（ストレージを残したままメモリ初期化 → 再水和）
    resetProEditsState({ clearStorage: false });
    expect(resolveClipPowerWindow(getProEditsState(), clipA.id).enabled).toBe(false);

    proEditsStoreActions.hydratePowerWindowsFromStorage();
    const restoredA = resolveClipPowerWindow(getProEditsState(), clipA.id);
    expect(restoredA.enabled).toBe(true);
    expect(restoredA.shape).toBe("oval");
    expect(restoredA.rotationDeg).toBe(18);
    expect(restoredA.showMaskOverlay).toBe(true);
    expect(restoredA.grade.exposure).toBeCloseTo(0.35, 2);

    // 3. ProgramMonitor のアクティブ判定とライブ描画属性が選択クリップ設定と連動する
    const resolvedForMonitor = resolveActivePowerWindowForFrame(
      [clipA],
      clipA.id,
      getProEditsState().powerWindows,
    );
    expect(resolvedForMonitor?.enabled).toBe(true);

    const laptopStudio = buildMockStudio(added.project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
      playheadMs: 1200,
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
    });

    const monitorHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: laptopStudio }),
    );
    expect(monitorHtml).toContain('data-power-window-active="true"');
    expect(monitorHtml).toContain('data-power-window-mask-overlay="true"');

    // 4. 1280×720 (laptop) および 1920×1080 (desktop) 既定では ColorWheelsPanel 内の部分色補正・特定色キー <details> アコーディオンが揃って折りたたまれている (Issue #292)
    const desktopStudio = buildMockStudio(added.project, timeline, {
      density: "desktop",
      viewportWidth: 1920,
      playheadMs: 1200,
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
    });
    for (const studioVariant of [laptopStudio, desktopStudio]) {
      const collapsedColorHtml = renderToStaticMarkup(
        createElement(ColorWheelsPanel, {
          studio: studioVariant,
          selectedClip: clipA,
        }),
      );
      const detailsTag =
        collapsedColorHtml.match(
          /<details[^>]*data-testid="timeline-power-window-section"[^>]*>/,
        )?.[0] ?? "";
      const hslDetailsTag =
        collapsedColorHtml.match(
          /<details[^>]*data-testid="timeline-hsl-qualifier-section"[^>]*>/,
        )?.[0] ?? "";
      expect(detailsTag).not.toBe("");
      expect(detailsTag).not.toContain(" open");
      expect(hslDetailsTag).not.toBe("");
      expect(hslDetailsTag).not.toContain(" open");
      expect(collapsedColorHtml).toContain("部分色補正ウィンドウ");
      expect(collapsedColorHtml).toContain("特定色キー色補正");
    }

    // 5. 展開時および PowerWindowPanel 単体で純日本語ラベル・4 プリセット・単一リセットボタン・英語専門用語ゼロを検証
    const expandedColorHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, {
        studio: laptopStudio,
        selectedClip: clipA,
        initialPowerWindowOpen: true,
      }),
    );
    const expandedDetailsTag =
      expandedColorHtml.match(
        /<details[^>]*data-testid="timeline-power-window-section"[^>]*>/,
      )?.[0] ?? "";
    expect(expandedDetailsTag).toContain("open");
    expect(expandedColorHtml).toContain('data-testid="power-window-panel"');

    const panelHtml = renderToStaticMarkup(
      createElement(PowerWindowPanel, {
        config: restoredA,
        onChange: () => {},
        onReset: () => {},
      }),
    );

    // 必須日本語ラベルすべてが存在する
    for (const label of [
      "部分補正を有効",
      "プリセット",
      "形状",
      "楕円",
      "矩形",
      "線形",
      "中心 X",
      "中心 Y",
      "幅",
      "高さ",
      "角度",
      "ぼかし",
      "外側を補正（反転）",
      "マスク範囲を表示",
      "露出",
      "コントラスト",
      "彩度",
      "色温度",
      "リセット",
    ]) {
      expect(panelHtml).toContain(label);
    }

    // 4 プリセットすべてが省略なしで描画される
    expect(POWER_WINDOW_PRESETS).toHaveLength(4);
    for (const preset of POWER_WINDOW_PRESETS) {
      expect(panelHtml).toContain(preset.label);
    }

    // 「リセット」ボタンは単一のみ（PrecisionSlider 側のアイコンボタンにはテキスト無し）
    const resetTextMatches = panelHtml.match(/>リセット</g) ?? [];
    expect(resetTextMatches).toHaveLength(1);

    // パネルの可視テキストに生の英語専門用語が含まれない
    const visibleText = panelHtml.replace(/<[^>]+>/g, " ");
    for (const forbiddenEnglish of [
      "Power Window",
      "Oval",
      "Rectangle",
      "Linear",
      "Feather",
      "Invert",
      "Highlight",
      "Overlay",
      "Exposure",
      "Contrast",
      "Saturation",
      "Temperature",
      "Preset",
      "Reset",
    ]) {
      expect(visibleText).not.toContain(forbiddenEnglish);
    }

    // リセット操作で既定値へ戻り永続ストレージからも削除される
    proEditsStoreActions.resetPowerWindow(clipA.id);
    resetProEditsState({ clearStorage: false });
    proEditsStoreActions.hydratePowerWindowsFromStorage();
    expect(resolveClipPowerWindow(getProEditsState(), clipA.id).enabled).toBe(false);
  });
});
