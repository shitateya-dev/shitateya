import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { HistogramBuckets } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  BLEND_MODE_CATALOG,
  BLEND_MODE_GROUPS,
  type ProBlendModeId,
} from "../features/inspector/blendModeCatalog";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import {
  applyAutoLevelsToState,
  createDefaultHslMixerState,
  createDefaultLevelsState,
  HSL_COLOR_BANDS,
  LEVELS_CHANNELS,
  updateHslBand,
} from "../features/inspector/PhotoLevelsHslPanel";
import {
  BACKEND_SUPPORTED_BLEND_MODES,
  executeLayerBlendModeChange,
  filterLayersForPanel,
  isBackendBlendMode,
  LayersPanel,
  resolveLayerEffectiveBlendMode,
  toBackendBlendModeDto,
} from "../features/layers/LayersPanel";
import { photoProActions } from "../features/photo/photoProStore";
import type { BlendModeDto, ProjectSnapshotDto_Serialize } from "../generated/bindings";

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
      version: "0.0.7",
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

function createSampleHistogram(minBin = 48, maxBin = 208): HistogramBuckets {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);
  let maxCount = 0;

  for (let i = minBin; i <= maxBin; i += 1) {
    const mid = (minBin + maxBin) / 2;
    const halfSpan = Math.max(1, (maxBin - minBin) / 2);
    const count = Math.max(12, Math.round(900 * (1 - Math.abs(i - mid) / (halfSpan + 1))));
    r[i] = count;
    g[i] = count;
    b[i] = count;
    luma[i] = count;
    maxCount = Math.max(maxCount, count);
  }

  return {
    r,
    g,
    b,
    luma,
    maxCount,
    shadowClipped: false,
    highlightClipped: false,
    meanRgb: [128, 128, 128],
  };
}

afterEach(() => {
  photoProActions.resetPhotoProState();
});

describe("Issue #92: PhotoInspector レベル補正・8色 HSL ミキサー統合 ＆ LayersPanel 17 種グループ化ブレンドモード配線シナリオ", () => {
  it("シナリオ 1: PhotoInspector 上にレベル補正・HSL ミキサーが表示され、ヒストグラム背景と編集状態・初期化導線が連動する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Photo_Levels_Hsl_Wiring",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withPhoto = await client.addLayer({
      projectId: baseProject.id,
      name: "夕景ポートレート",
      kind: "image",
      sourcePath: "/samples/sunset_portrait.jpg",
    });

    const histogram = createSampleHistogram(48, 208);
    const studio = buildMockStudioController(withPhoto, { histogram });

    // 初期状態（ニュートラル）：ヒストグラム背景付きでレベル補正・HSL セクションが表示され、変更ドットなし
    const neutralHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    expect(neutralHtml).toContain('data-testid="photo-inspector-levels-hsl-section"');
    expect(neutralHtml).toContain("レベル補正 ＆ HSL ミキサー");
    expect(neutralHtml).toContain('data-testid="photo-levels-hsl-panel"');
    expect(neutralHtml).toContain('data-testid="photo-levels-section"');
    expect(neutralHtml).toContain('data-testid="levels-histogram-path"');
    expect(neutralHtml).toContain('data-testid="photo-hsl-mixer-section"');
    expect(neutralHtml).not.toContain('data-testid="inspector-levels-hsl-modified-dot"');
    expect(neutralHtml).toContain('aria-label="レベル補正と HSL を初期化"');
    for (const ch of LEVELS_CHANNELS) {
      expect(neutralHtml).toContain(`data-levels-channel="${ch.id}"`);
    }
    for (const band of HSL_COLOR_BANDS) {
      expect(neutralHtml).toContain(`data-hsl-band="${band.id}"`);
    }
    // 既存セクション（トーンカーブ・カラーホイール・色調補正・変形・クロップ）もすべて共存
    expect(neutralHtml).toContain("トーンカーブ (RGB)");
    expect(neutralHtml).toContain("カラーホイール (Lift / Gamma / Gain)");
    expect(neutralHtml).toContain("色調補正 (マスター)");
    expect(neutralHtml).toContain("レイヤー変形・エフェクト");
    expect(neutralHtml).toContain("クロップ (X / Y / W / H)");

    // レベル補正（自動レベル＋出力レンジ調整）と 8 色 HSL（赤・青）を編集した状態を渡すと変更インジケータが点灯する
    const autoLevels = applyAutoLevelsToState(createDefaultLevelsState(), histogram, "rgb");
    const editedLevels = {
      ...autoLevels,
      rgb: {
        ...autoLevels.rgb,
        gamma: 1.3,
        outputBlack: 12,
        outputWhite: 244,
      },
    };
    const editedHsl = updateHslBand(
      updateHslBand(createDefaultHslMixerState(), "red", { hue: 20, saturation: 30, lightness: 8 }),
      "blue",
      { saturation: -25 },
    );

    const editedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio,
        levels: editedLevels,
        hsl: editedHsl,
      }),
    );
    expect(editedHtml).toContain('data-testid="inspector-levels-hsl-modified-dot"');
    expect(editedHtml).toContain("12 〜 244");
    expect(editedHtml).toContain('data-hsl-modified="red"');
    expect(editedHtml).toContain('data-hsl-modified="blue"');

    // ヒストグラム未到着時は待機表示で安全に描画され、セクション折り畳み時も既存機能が保たれる
    const waitingStudio = buildMockStudioController(withPhoto, { histogram: null });
    const waitingHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: waitingStudio }),
    );
    expect(waitingHtml).toContain("ヒストグラム待機中");
    expect(waitingHtml).not.toContain('data-testid="levels-histogram-path"');

    const collapsedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialLevelsHslOpen: false }),
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('data-testid="photo-levels-hsl-panel"');
  });

  it("シナリオ 2: LayersPanel のブレンドモードが 6 グループ・全 17 種の optgroup 構成で選択でき、日本語・英語検索にも対応する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Blend_Mode_Catalog_UI",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withPhoto = await client.addLayer({
      projectId: baseProject.id,
      name: "ベース写真",
      kind: "image",
      sourcePath: "/samples/base.png",
    });
    const withGlow = await client.addLayer({
      projectId: withPhoto.id,
      name: "ハイライト演出",
      kind: "adjustment",
      sourcePath: null,
    });

    const glowLayer = withGlow.layers[withGlow.layers.length - 1];
    const studio = buildMockStudioController(withGlow, {
      selectedLayerId: glowLayer.id,
    });

    const html = renderToStaticMarkup(
      createElement(LayersPanel, {
        studio,
        initialBlendModeOverrides: { [glowLayer.id]: "soft_light" },
      }),
    );

    // 6 グループ optgroup と全 17 モード option が描画される
    expect(html).toContain('data-testid="layer-blend-mode-select"');
    expect(BLEND_MODE_GROUPS).toHaveLength(6);
    for (const group of BLEND_MODE_GROUPS) {
      expect(html).toContain(`data-blend-group="${group.id}"`);
      expect(html).toContain(`label="${group.label} (${group.englishLabel})"`);
    }
    expect(BLEND_MODE_CATALOG).toHaveLength(17);
    for (const mode of BLEND_MODE_CATALOG) {
      expect(html).toContain(`value="${mode.id}"`);
      expect(html).toContain(`${mode.label} (${mode.englishLabel})`);
    }

    // バックエンドで全 17 モードがネイティブ対応済みのため、フォールバック案内は出ずに選択ラベルが表示される
    expect(html).toContain(`data-layer-blend-mode="soft_light"`);
    expect(html).not.toContain('data-testid="blend-mode-fallback-hint"');

    // 検索フィルタは拡張ブレンドモードの日本語名・英語識別子のどちらでも一致する
    const orderedTopFirst = withGlow.layers.slice().reverse();
    expect(
      filterLayersForPanel(orderedTopFirst, "ソフトライト", "all", {
        [glowLayer.id]: "soft_light",
      }).map((l) => l.id),
    ).toEqual([glowLayer.id]);
    expect(
      filterLayersForPanel(orderedTopFirst, "soft_light", "all", {
        [glowLayer.id]: "soft_light",
      }).map((l) => l.id),
    ).toEqual([glowLayer.id]);
  });

  it("シナリオ 3: バックエンド未対応の拡張ブレンドモード選択時もクラッシュせず状態保持と安全なフォールバック変換を行う", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Blend_Mode_Fallback_Resilience",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: baseProject.id,
      name: "合成レイヤー",
      kind: "image",
      sourcePath: "/samples/overlay.png",
    });
    const targetLayer = withLayer.layers[0];

    // 全 17 UI モード＋LinearBurn の 18 種すべてがバックエンド BlendModeDto としてネイティブ対応
    expect(BACKEND_SUPPORTED_BLEND_MODES).toHaveLength(18);
    for (const def of BLEND_MODE_CATALOG) {
      const mapped = toBackendBlendModeDto(def.id);
      expect(isBackendBlendMode(mapped)).toBe(true);
    }

    // 全 17 UI モードのネイティブ写像検証（"add" -> "linear_dodge" を含む）
    expect(toBackendBlendModeDto("multiply")).toBe("multiply");
    expect(toBackendBlendModeDto("color_burn")).toBe("color_burn");
    expect(toBackendBlendModeDto("color_dodge")).toBe("color_dodge");
    expect(toBackendBlendModeDto("add")).toBe("linear_dodge");
    expect(toBackendBlendModeDto("soft_light")).toBe("soft_light");
    expect(toBackendBlendModeDto("hard_light")).toBe("hard_light");
    expect(toBackendBlendModeDto("difference")).toBe("difference");
    expect(toBackendBlendModeDto("exclusion")).toBe("exclusion");
    expect(toBackendBlendModeDto("hue")).toBe("hue");
    expect(toBackendBlendModeDto("saturation")).toBe("saturation");
    expect(toBackendBlendModeDto("color")).toBe("color");
    expect(toBackendBlendModeDto("luminosity")).toBe("luminosity");
    // PSD キーや未知文字列でも安全に正規化される
    expect(toBackendBlendModeDto("sLit")).toBe("soft_light");
    expect(toBackendBlendModeDto("lddg")).toBe("linear_dodge");
    expect(toBackendBlendModeDto("lbrn")).toBe("linear_burn");
    expect(toBackendBlendModeDto("unknown_future_mode")).toBe("normal");

    // 1. ネイティブモード（multiply）はフォールバックなしでそのままバックエンドへ送信
    const updateCalls: { layerId: string; blendMode?: BlendModeDto }[] = [];
    const callbackCalls: { layerId: string; mode: ProBlendModeId; fallback: BlendModeDto }[] = [];
    const studio = buildMockStudioController(withLayer, {
      updateLayer: vi.fn(async (layerId, patch) => {
        updateCalls.push({ layerId, blendMode: patch.blendMode });
      }),
    });

    const nativeRes = await executeLayerBlendModeChange(studio, targetLayer, "multiply", {
      onBlendModeChange: (layerId, mode, fallback) => {
        callbackCalls.push({ layerId, mode, fallback });
      },
    });
    expect(nativeRes?.mode).toBe("multiply");
    expect(nativeRes?.backendBlendMode).toBe("multiply");
    expect(nativeRes?.usedFallback).toBe(false);
    expect(updateCalls[0]).toEqual({ layerId: targetLayer.id, blendMode: "multiply" });

    // 2. 拡張モード（soft_light）もフォールバックなしでネイティブ送信しつつ UI 上も soft_light を保持
    const extendedRes = await executeLayerBlendModeChange(studio, targetLayer, "soft_light", {
      onBlendModeChange: (layerId, mode, fallback) => {
        callbackCalls.push({ layerId, mode, fallback });
      },
    });
    expect(extendedRes?.mode).toBe("soft_light");
    expect(extendedRes?.backendBlendMode).toBe("soft_light");
    expect(extendedRes?.usedFallback).toBe(false);
    expect(updateCalls[1]).toEqual({ layerId: targetLayer.id, blendMode: "soft_light" });
    expect(callbackCalls[1]).toEqual({
      layerId: targetLayer.id,
      mode: "soft_light",
      fallback: "soft_light",
    });

    // バックエンド反映前（normal）・反映後（soft_light）ともに soft_light が保持され、外部 Undo（screen）時は自動で追従する
    const overrides = extendedRes ? { [targetLayer.id]: extendedRes.override } : {};
    expect(
      resolveLayerEffectiveBlendMode({ id: targetLayer.id, blendMode: "normal" }, overrides),
    ).toBe("soft_light");
    expect(
      resolveLayerEffectiveBlendMode({ id: targetLayer.id, blendMode: "soft_light" }, overrides),
    ).toBe("soft_light");
    expect(
      resolveLayerEffectiveBlendMode({ id: targetLayer.id, blendMode: "screen" }, overrides),
    ).toBe("screen");

    // 3. バックエンド IPC が例外を投げてもクラッシュせず拡張選択状態を返す
    const failingStudio = buildMockStudioController(withLayer, {
      updateLayer: vi.fn(async () => {
        throw new Error("backend updateLayer rejected");
      }),
    });
    const resilientRes = await executeLayerBlendModeChange(
      failingStudio,
      targetLayer,
      "luminosity",
    );
    expect(resilientRes?.mode).toBe("luminosity");
    expect(resilientRes?.backendBlendMode).toBe("luminosity");
    expect(resilientRes?.usedFallback).toBe(false);

    // 4. ロック中レイヤーでは変更を無視し updateLayer を呼ばない
    const lockedUpdateSpy = vi.fn(async () => {});
    const lockedStudio = buildMockStudioController(withLayer, { updateLayer: lockedUpdateSpy });
    const lockedRes = await executeLayerBlendModeChange(
      lockedStudio,
      { ...targetLayer, locked: true },
      "color_dodge",
    );
    expect(lockedRes).toBeNull();
    expect(lockedUpdateSpy).not.toHaveBeenCalled();
  });
});
