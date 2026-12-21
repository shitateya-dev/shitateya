import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  getMonitorSafeZoneState,
  MONITOR_SAFE_ZONE_STORAGE_KEY,
  monitorSafeZoneActions,
} from "../features/timeline/monitorSafeZoneStore";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import { resetAudioMixerState } from "../features/timeline/playbackEngine";
import { SAFE_ZONE_GUIDE_OPTIONS } from "../features/timeline/safeZoneGuides";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMonitorStudioStub(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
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
    workspace: "timeline",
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
    selectedTrackId: null,
    selectedClipId: null,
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

function installMockLocalStorage(): Map<string, string> {
  const backing = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.has(key) ? (backing.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, value);
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: mockStorage,
  });
  return backing;
}

async function createSampleTimelineFixture() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "SafeZone_Monitor_Wire_Scenario",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const added = await client.addMediaAssets({
    projectId: project.id,
    paths: ["/media/short_hook.mp4"],
  });
  const timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v1",
    items: [{ assetId: added.addedAssets[0].id, durationMs: 6000 }],
    placementMode: "append",
  });
  return { project: added.project, timeline };
}

describe("ProgramMonitor 安全域・構図ガイドライブ統合シナリオ (Issue #159 Part 2)", () => {
  beforeEach(() => {
    resetAudioMixerState();
    installMockLocalStorage();
    monitorSafeZoneActions.reset();
  });

  afterEach(() => {
    monitorSafeZoneActions.reset();
  });

  it("シナリオ 1: ProgramMonitor を開くと安全域ガイド切替ボタンがヘッダーにコンパクト表示され、再生・シャトル操作バーを一切妨げない", async () => {
    const { project, timeline } = await createSampleTimelineFixture();
    const studio = buildMonitorStudioStub(project, timeline);

    // 初期状態はツールバー折りたたみ済み＆ガイド非描画でコンパクトに収まる
    const collapsedHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));

    expect(collapsedHtml).toContain('data-testid="monitor-safe-zone-toggle"');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('data-testid="monitor-safe-zone-bar"');
    expect(collapsedHtml).not.toContain('data-testid="safe-zone-toolbar"');
    expect(collapsedHtml).not.toContain('data-testid="safe-zone-overlay-svg"');

    // 再生・コマ送り・シャトル速度・音量メーター等のモニター基本操作がすべてそのまま使える
    expect(collapsedHtml).toContain('aria-label="モニター比率プリセット"');
    expect(collapsedHtml).toContain('aria-label="プレビュー解像度"');
    expect(collapsedHtml).toContain('aria-label="再生"');
    expect(collapsedHtml).toContain('aria-label="1フレーム戻る"');
    expect(collapsedHtml).toContain('aria-label="1フレーム進む"');
    expect(collapsedHtml).toContain('aria-label="シャトル再生速度"');
    expect(collapsedHtml).toContain("0.5x");
    expect(collapsedHtml).toContain("1x");
    expect(collapsedHtml).toContain("2x");
    expect(collapsedHtml).toContain('data-testid="monitor-audio-meter"');

    // ワンクリックでツールバーを展開すると、再生操作バーを維持したまま全8ガイド切替と不透明度スライダーが表示される
    monitorSafeZoneActions.toggleToolbar();
    const expandedHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));

    expect(expandedHtml).toContain('data-testid="monitor-safe-zone-toggle"');
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('data-testid="monitor-safe-zone-bar"');
    expect(expandedHtml).toContain('data-testid="safe-zone-toolbar"');
    expect(expandedHtml).toContain('data-testid="safe-zone-opacity-slider"');
    for (const option of SAFE_ZONE_GUIDE_OPTIONS) {
      expect(expandedHtml).toContain(`data-testid="safe-zone-toggle-${option.id}"`);
    }
    expect(expandedHtml).toContain('aria-label="再生"');
    expect(expandedHtml).toContain('aria-label="シャトル再生速度"');
  });

  it("シナリオ 2: 三分割構図・放送安全域(90%/80%)・TikTok 9:16 を切り替えると、非破壊 pointer-events-none の SafeZoneOverlay SVG がモニター映像上へ直接重ねられ、設定が永続化される", async () => {
    const { project, timeline } = await createSampleTimelineFixture();

    monitorSafeZoneActions.setToolbarOpen(true);
    monitorSafeZoneActions.toggleGuide("rule_of_thirds");
    monitorSafeZoneActions.toggleGuide("broadcast_safe");
    monitorSafeZoneActions.toggleGuide("tiktok_9_16");
    monitorSafeZoneActions.setOpacity(0.85);

    const studio = buildMonitorStudioStub(project, timeline, {
      monitorAspectId: "vertical_9_16",
      showSafeGuides: true,
    });
    const html = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));

    // 非破壊オーバーレイが monitor-stage 内に pointer-events-none で描画され、クリック・スクラブを阻害しない
    expect(html).toContain('data-testid="monitor-stage"');
    expect(html).toContain('data-testid="safe-zone-overlay"');
    expect(html).toContain('data-visible="true"');
    expect(html).toContain('data-testid="safe-zone-overlay-svg"');
    expect(html).toMatch(/data-testid="safe-zone-overlay"[^>]*pointer-events-none/);
    expect(html).toMatch(/data-testid="safe-zone-overlay-svg"[^>]*pointer-events-none/);
    expect(html).toContain('viewBox="0 0 1080 1920"');
    expect(html).toContain("opacity:0.85");

    // 3 種類のレイヤーすべてが重畳表示されている
    expect(html).toContain('data-testid="safe-zone-layer-rule_of_thirds"');
    expect(html).toContain('data-testid="safe-zone-layer-broadcast_safe"');
    expect(html).toContain('data-testid="broadcast-action-safe-rect"');
    expect(html).toContain('data-testid="broadcast-title-safe-rect"');
    expect(html).toContain("ACTION 90%");
    expect(html).toContain("TITLE 80%");
    expect(html).toContain('data-testid="safe-zone-layer-tiktok_9_16"');
    expect(html).toContain('data-testid="sns-safe-rect-tiktok_9_16"');
    expect(html).toContain("TikTok 安全域 (9:16)");
    expect(html).toContain('data-testid="monitor-safe-zone-count"');
    expect(html).toContain(">3<");

    // localStorage へ永続化され、再読込時はツールバー折りたたみ状態でガイド選択と不透明度が復元される
    const storedRaw = globalThis.localStorage.getItem(MONITOR_SAFE_ZONE_STORAGE_KEY);
    expect(storedRaw).toBeTruthy();
    monitorSafeZoneActions.reset({ clearStorage: false });
    const restored = monitorSafeZoneActions.hydrateFromStorage();
    expect(restored.toolbarOpen).toBe(false);
    expect(restored.activeGuides).toEqual(["rule_of_thirds", "broadcast_safe", "tiktok_9_16"]);
    expect(restored.opacity).toBe(0.85);

    // ツールバーを閉じた状態でも選択済みガイドの SVG はモニター上に残り、一時非表示ボタンで素早く消せる
    const collapsedWithGuidesHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(collapsedWithGuidesHtml).not.toContain('data-testid="monitor-safe-zone-bar"');
    expect(collapsedWithGuidesHtml).toContain('data-testid="safe-zone-overlay-svg"');
    expect(collapsedWithGuidesHtml).toContain('data-testid="monitor-safe-zone-visibility"');

    monitorSafeZoneActions.toggleVisible();
    const mutedOverlayHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(mutedOverlayHtml).not.toContain('data-testid="safe-zone-overlay-svg"');

    // 全解除で選択もクリアされる
    monitorSafeZoneActions.clearAllGuides();
    expect(getMonitorSafeZoneState().activeGuides).toEqual([]);
  });

  it("シナリオ 3: キャンバス比率を 16:9 (1920×1080) と 9:16 (1080×1920) 間で切り替えると、オーバーレイ座標と SNS プリセットがはみ出しゼロで自動追従する", async () => {
    const { project, timeline } = await createSampleTimelineFixture();

    // 16:9 横型で三分割 + 放送安全域 + YouTube 16:9 を有効化
    monitorSafeZoneActions.setActiveGuides(["rule_of_thirds", "broadcast_safe", "youtube_16_9"]);

    const landscapeStudio = buildMonitorStudioStub(project, timeline, {
      monitorAspectId: "landscape_16_9",
      showSafeGuides: true,
    });
    const landscapeHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: landscapeStudio }),
    );

    expect(landscapeHtml).toContain('data-aspect-preset="landscape_16_9"');
    expect(landscapeHtml).toContain('data-frame-size="1920x1080"');
    expect(landscapeHtml).toContain('viewBox="0 0 1920 1080"');
    expect(landscapeHtml).toContain('data-testid="safe-zone-layer-youtube_16_9"');
    expect(landscapeHtml).toContain("YouTube 安全域 (16:9)");
    // 1920×1080 放送安全域の厳密な座標（90% = 1728×972, 80% = 1536×864）
    expect(landscapeHtml).toContain('width="1728" height="972"');
    expect(landscapeHtml).toContain('width="1536" height="864"');
    // ステージとオーバーレイ双方が overflow-hidden / max-h-full max-w-full によるはみ出し防止を持つ
    expect(landscapeHtml).toMatch(/data-testid="monitor-stage"[^>]*overflow-hidden/);
    expect(landscapeHtml).toMatch(/data-testid="monitor-stage"[^>]*max-h-full max-w-full/);
    expect(landscapeHtml).toMatch(/data-testid="safe-zone-overlay"[^>]*overflow-hidden/);

    // 9:16 縦型 (1080×1920) へプリセット切替 → YouTube 16:9 が TikTok 9:16 へ自動切替され、構図・放送安全域は維持される
    monitorSafeZoneActions.syncPresetForAspect(1080, 1920);
    expect(getMonitorSafeZoneState().activeGuides).toEqual([
      "rule_of_thirds",
      "broadcast_safe",
      "tiktok_9_16",
    ]);

    const portraitStudio = buildMonitorStudioStub(project, timeline, {
      monitorAspectId: "vertical_9_16",
      showSafeGuides: true,
    });
    const portraitHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: portraitStudio }),
    );

    expect(portraitHtml).toContain('data-aspect-preset="vertical_9_16"');
    expect(portraitHtml).toContain('data-frame-size="1080x1920"');
    expect(portraitHtml).toContain('viewBox="0 0 1080 1920"');
    expect(portraitHtml).toContain('data-testid="safe-zone-layer-tiktok_9_16"');
    expect(portraitHtml).not.toContain('data-testid="safe-zone-layer-youtube_16_9"');
    // 1080×1920 放送安全域の厳密な座標（縦横が反転し 90% = 972×1728, 80% = 864×1536）
    expect(portraitHtml).toContain('width="972" height="1728"');
    expect(portraitHtml).toContain('width="864" height="1536"');
    expect(portraitHtml).toMatch(/aspect-ratio:\s*1080\s*\/\s*1920/);

    // 縦型で Reels を選んだあとに 16:9 へ戻し、再度 9:16 へ切り替えると Reels の選択が記憶されて復元される
    monitorSafeZoneActions.toggleGuide("reels_9_16");
    expect(getMonitorSafeZoneState().activeGuides).toEqual([
      "rule_of_thirds",
      "broadcast_safe",
      "reels_9_16",
    ]);

    monitorSafeZoneActions.syncPresetForAspect(1920, 1080);
    expect(getMonitorSafeZoneState().activeGuides).toEqual([
      "rule_of_thirds",
      "broadcast_safe",
      "youtube_16_9",
    ]);

    monitorSafeZoneActions.syncPresetForAspect(1080, 1920);
    expect(getMonitorSafeZoneState().activeGuides).toEqual([
      "rule_of_thirds",
      "broadcast_safe",
      "reels_9_16",
    ]);

    const portraitReelsHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: portraitStudio }),
    );
    expect(portraitReelsHtml).toContain('data-testid="safe-zone-layer-reels_9_16"');
    expect(portraitReelsHtml).toContain("Reels 安全域 (9:16)");
  });
});
