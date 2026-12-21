import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { getRecoveryState, resetRecoveryStore } from "../features/recovery/recoveryStore";
import {
  executeMonitorClearPreviewCache,
  ProgramMonitor,
} from "../features/timeline/ProgramMonitor";
import { buildTimelineFrameCacheKey, FrameLruCache } from "../features/timeline/playbackEngine";
import {
  computeProxyCanvasSize,
  computeProxyPreviewMaxWidth,
  formatPlaybackTelemetryLabel,
  getProxyPlaybackMode,
  getProxyResolutionLabel,
  PlaybackFpsTelemetry,
  PROXY_PLAYBACK_STORAGE_KEY,
  proxyPlaybackStoreActions,
  setProxyPlaybackMode,
  subscribeProxyPlaybackMode,
} from "../features/timeline/proxyPlaybackEngine";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function buildMonitorStudioStub(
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
    previewScale: getProxyPlaybackMode(),
    setPreviewScale: (next) => {
      setProxyPlaybackMode(next);
    },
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

function extractTagByTestId(html: string, testId: string): string {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html.match(new RegExp(`<[^>]*data-testid="${escaped}"[^>]*>`))?.[0] ?? "";
}

describe("Issue #253: プロキシ再生画質切替（原寸 / 1/2 / 1/4）・実測 FPS & コマ落ち監視・キャッシュ初期化", () => {
  const originalLocalStorage = globalThis.localStorage;
  let memoryStorage: MemoryStorage;

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
    proxyPlaybackStoreActions.reset({ clearStorage: true });
    resetRecoveryStore(memoryStorage, { clearStorage: true });
  });

  afterEach(() => {
    proxyPlaybackStoreActions.reset({ clearStorage: true });
    resetRecoveryStore(memoryStorage, { clearStorage: true });
    if (originalLocalStorage === undefined) {
      Reflect.deleteProperty(globalThis, "localStorage");
    } else {
      Object.defineProperty(globalThis, "localStorage", {
        value: originalLocalStorage,
        configurable: true,
        writable: true,
      });
    }
  });

  it("シナリオ 1: 1920×1080 および 3840×2160 タイムラインで 原寸 -> 1/2 -> 1/4 を切り替えるとプレビュー取得幅が確実に軽量化され、再起動後も復元され、本書き出し解像度は一切変化しない", async () => {
    const client = createBrowserStudioClient();

    // 1. 1920×1080 フルHDタイムライン
    const fhdProject = await client.createProject({
      name: "FHD_Proxy_Scenario",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const fhdMedia = await client.addMediaAssets({
      projectId: fhdProject.id,
      paths: ["/studio/vlog_fhd.mp4"],
    });
    const fhdTimeline = await client.appendMediaClips({
      projectId: fhdProject.id,
      trackId: "v1",
      items: [{ assetId: fhdMedia.addedAssets[0].id, durationMs: 6000 }],
      placementMode: "append",
    });

    expect(computeProxyPreviewMaxWidth(fhdProject.canvas.width, "full")).toBe(1920);
    expect(computeProxyPreviewMaxWidth(fhdProject.canvas.width, "half")).toBe(960);
    expect(computeProxyPreviewMaxWidth(fhdProject.canvas.width, "quarter")).toBe(480);

    // 2. 3840×2160 4K タイムライン
    const uhdProject = await client.createProject({
      name: "UHD_4K_Proxy_Scenario",
      canvas: { width: 3840, height: 2160, fps: 30, backgroundHex: "#141518" },
    });
    const uhdMedia = await client.addMediaAssets({
      projectId: uhdProject.id,
      paths: ["/studio/cinema_4k.mp4"],
    });
    const uhdTimeline = await client.appendMediaClips({
      projectId: uhdProject.id,
      trackId: "v1",
      items: [{ assetId: uhdMedia.addedAssets[0].id, durationMs: 8000 }],
      placementMode: "append",
    });

    expect(computeProxyPreviewMaxWidth(uhdProject.canvas.width, "full")).toBe(1920);
    expect(computeProxyPreviewMaxWidth(uhdProject.canvas.width, "half")).toBe(1920);
    expect(computeProxyPreviewMaxWidth(uhdProject.canvas.width, "quarter")).toBe(960);

    // ブラウザ Canvas 描画解像度も段階的に軽量化される
    const canvasFull = computeProxyCanvasSize(1920, 1080, "full");
    const canvasHalf = computeProxyCanvasSize(1920, 1080, "half");
    const canvasQuarter = computeProxyCanvasSize(1920, 1080, "quarter");
    expect(canvasFull.width).toBeGreaterThan(canvasHalf.width);
    expect(canvasHalf.width).toBeGreaterThan(canvasQuarter.width);

    // 3. 状態切替の購読通知 & localStorage 永続化・再読込復元
    const observedTransitions: string[] = [];
    const unsubscribe = subscribeProxyPlaybackMode(() => {
      observedTransitions.push(getProxyPlaybackMode());
    });

    setProxyPlaybackMode("half");
    setProxyPlaybackMode("quarter");
    unsubscribe();

    expect(observedTransitions).toEqual(["half", "quarter"]);
    expect(memoryStorage.getItem(PROXY_PLAYBACK_STORAGE_KEY)).toContain('"quarter"');

    // アプリ再起動相当（メモリ初期化後にストレージから復元）
    proxyPlaybackStoreActions.reset({ clearStorage: false });
    expect(getProxyPlaybackMode()).toBe("full");
    expect(proxyPlaybackStoreActions.hydrateFromStorage()).toBe("quarter");
    expect(getProxyPlaybackMode()).toBe("quarter");
    expect(getProxyResolutionLabel(getProxyPlaybackMode())).toBe("1/4");

    // 4. 1/4 プロキシ再生中でも、確認フレーム取得は軽量幅になり、書き出し画質は 1920×1080 / 3840×2160 のまま不変
    const previewHalf = await client.renderTimelineFrame({
      projectId: fhdProject.id,
      timeMs: 1000,
      maxWidth: computeProxyPreviewMaxWidth(fhdProject.canvas.width, "half"),
    });
    const previewQuarter = await client.renderTimelineFrame({
      projectId: fhdProject.id,
      timeMs: 1000,
      maxWidth: computeProxyPreviewMaxWidth(fhdProject.canvas.width, "quarter"),
    });
    expect(previewHalf.width).toBe(960);
    expect(previewQuarter.width).toBe(480);

    const preview4kQuarter = await client.renderTimelineFrame({
      projectId: uhdProject.id,
      timeMs: 1000,
      maxWidth: computeProxyPreviewMaxWidth(uhdProject.canvas.width, "quarter"),
    });
    expect(preview4kQuarter.width).toBe(960);

    // プロジェクト・タイムライン・本書き出しの解像度は一切汚染されない
    const latestFhdProject = await client.getProject(fhdProject.id);
    const latestUhdProject = await client.getProject(uhdProject.id);
    expect(latestFhdProject.canvas.width).toBe(1920);
    expect(latestFhdProject.canvas.height).toBe(1080);
    expect(fhdTimeline.width).toBe(1920);
    expect(fhdTimeline.height).toBe(1080);

    expect(latestUhdProject.canvas.width).toBe(3840);
    expect(latestUhdProject.canvas.height).toBe(2160);
    expect(uhdTimeline.width).toBe(3840);
    expect(uhdTimeline.height).toBe(2160);

    const exported4k = await client.exportVideo({
      projectId: uhdProject.id,
      outputPath: "/exports/cinema_4k_master.mp4",
      width: latestUhdProject.canvas.width,
      height: latestUhdProject.canvas.height,
      fps: 30,
      mixPreset: "full_mix",
      includeSubtitles: true,
    });
    expect(exported4k.ffmpegFilterSummary).toContain("3840x2160@30fps");
  });

  it("シナリオ 2: 30fps の滑らかなフレーム間隔では「快適（コマ落ち 0）」と判定され、100ms 遅延が続くと正確なコマ落ち数とともに「コマ落ち」警告へ遷移する", () => {
    const telemetry = new PlaybackFpsTelemetry({ windowSize: 15, targetFps: 30 });

    // 初期状態は待機中
    const idleSnap = telemetry.getSnapshot();
    expect(idleSnap.status).toBe("idle");
    expect(idleSnap.measuredFps).toBe(0);
    expect(idleSnap.droppedFrames).toBe(0);
    expect(idleSnap.label).toBe("待機中");

    // 滑らかな 30fps（約 33.33ms 間隔）を 15 フレーム記録
    let timestampMs = 1000;
    telemetry.recordFrameTimestamp(timestampMs, 30);
    for (let i = 0; i < 15; i += 1) {
      timestampMs += 1000 / 30;
      telemetry.recordFrameTimestamp(timestampMs, 30);
    }

    const smoothSnap = telemetry.getSnapshot();
    expect(smoothSnap.status).toBe("smooth");
    expect(smoothSnap.measuredFps).toBeCloseTo(30.0, 1);
    expect(smoothSnap.droppedFrames).toBe(0);
    expect(smoothSnap.totalDroppedFrames).toBe(0);
    expect(smoothSnap.label).toBe("実測 30.0fps · 快適");

    // 高負荷で 100ms 間隔（10fps・30fps 目標に対して 1 回あたり 2 コマ落ち）を 5 回記録
    const slowTelemetry = new PlaybackFpsTelemetry({ windowSize: 15, targetFps: 30 });
    let slowTs = 5000;
    slowTelemetry.recordFrameTimestamp(slowTs, 30);
    for (let i = 0; i < 5; i += 1) {
      slowTs += 100;
      slowTelemetry.recordFrameTimestamp(slowTs, 30);
    }

    const droppingSnap = slowTelemetry.getSnapshot();
    expect(droppingSnap.status).toBe("dropping");
    expect(droppingSnap.measuredFps).toBeCloseTo(10.0, 1);
    expect(droppingSnap.droppedFrames).toBe(10); // 5 intervals × 2 dropped frames per 100ms @ 30fps
    expect(droppingSnap.totalDroppedFrames).toBe(10);
    expect(droppingSnap.label).toBe("実測 10.0fps · コマ落ち 10");

    // リングバッファが滑らかなフレームで一周するとローリング警告が自然回復する
    for (let i = 0; i < 15; i += 1) {
      slowTs += 1000 / 30;
      slowTelemetry.recordFrameTimestamp(slowTs, 30);
    }
    const recoveredSnap = slowTelemetry.getSnapshot();
    expect(recoveredSnap.status).toBe("smooth");
    expect(recoveredSnap.droppedFrames).toBe(0);
    expect(recoveredSnap.totalDroppedFrames).toBe(10);
    expect(recoveredSnap.measuredFps).toBeCloseTo(30.0, 1);

    // ラベル整形ヘルパーの境界確認
    expect(
      formatPlaybackTelemetryLabel({ status: "smooth", measuredFps: 29.8, droppedFrames: 0 }),
    ).toBe("実測 29.8fps · 快適");
    expect(
      formatPlaybackTelemetryLabel({ status: "dropping", measuredFps: 18.2, droppedFrames: 3 }),
    ).toBe("実測 18.2fps · コマ落ち 3");
  });

  it("シナリオ 3: ProgramMonitor がコンパクトな純日本語のプロキシ画質切替・FPS監視・キャッシュ消去を描画し、選択解像度に応じた軽量 maxWidth でフレーム取得・キャッシュ解放できる", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "Monitor_Proxy_UI_Scenario",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: created.id,
      paths: ["/studio/heavy_graded_4k.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: created.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 5000 }],
      placementMode: "append",
    });

    // 1. 原寸（full）では maxWidth=1920 でフレーム URI が構成され、日本語 UI が折り返しなしで描画される
    setProxyPlaybackMode("full");
    const fullHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, timeline, {
          clientMode: "tauri",
          playheadMs: 1200,
        }),
      }),
    );

    expect(fullHtml).toContain('aria-label="プレビュー解像度"');
    expect(fullHtml).toContain("再生画質");
    expect(fullHtml).toContain("原寸");
    expect(fullHtml).toContain("1/2");
    expect(fullHtml).toContain("1/4");
    expect(fullHtml).not.toContain(">Full<");
    expect(fullHtml).toContain('data-proxy-mode="full"');
    expect(fullHtml).toContain('data-preview-max-width="1920"');
    expect(fullHtml).toContain("maxWidth=1920");
    expect(fullHtml).toContain("LIVE FRAME");
    expect(fullHtml).toContain('data-testid="monitor-playback-fps-badge"');
    expect(fullHtml).toContain("待機中");
    expect(fullHtml).toContain('data-testid="monitor-clear-cache-button"');
    expect(fullHtml).toContain("キャッシュ消去");

    // 1280×720 で折り返し崩れを起こさないよう各コントロールチップに whitespace-nowrap が付与されている
    const switcherTag = extractTagByTestId(fullHtml, "monitor-proxy-resolution-switcher");
    const fpsBadgeTag = extractTagByTestId(fullHtml, "monitor-playback-fps-badge");
    const clearCacheTag = extractTagByTestId(fullHtml, "monitor-clear-cache-button");
    expect(switcherTag).toContain("whitespace-nowrap");
    expect(fpsBadgeTag).toContain("whitespace-nowrap");
    expect(clearCacheTag).toContain("whitespace-nowrap");

    // 2. 1/2 へ切り替えると maxWidth=960、1/4 へ切り替えると maxWidth=480 が実フレーム要求へ渡される
    setProxyPlaybackMode("half");
    const halfHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, timeline, {
          clientMode: "tauri",
          playheadMs: 1200,
        }),
      }),
    );
    expect(halfHtml).toContain('data-proxy-mode="half"');
    expect(halfHtml).toContain('data-preview-max-width="960"');
    expect(halfHtml).toContain("maxWidth=960");
    expect(extractTagByTestId(halfHtml, "monitor-proxy-res-half")).toContain('aria-pressed="true"');

    setProxyPlaybackMode("quarter");
    const quarterHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, timeline, {
          clientMode: "tauri",
          playheadMs: 1200,
        }),
      }),
    );
    expect(quarterHtml).toContain('data-proxy-mode="quarter"');
    expect(quarterHtml).toContain('data-preview-max-width="480"');
    expect(quarterHtml).toContain("maxWidth=480");
    expect(extractTagByTestId(quarterHtml, "monitor-proxy-res-quarter")).toContain(
      'aria-pressed="true"',
    );

    // 3. キャッシュ消去アクションを実行するとフレームキャッシュ・進行中キー・テレメトリが初期化され完了通知が出る
    const cache = new FrameLruCache<string>(16);
    const inFlight = new Set<string>();
    const key1 = buildTimelineFrameCacheKey({
      projectId: created.id,
      revision: timeline.revision,
      timeMs: 1200,
      maxWidth: 480,
    });
    const key2 = buildTimelineFrameCacheKey({
      projectId: created.id,
      revision: timeline.revision,
      timeMs: 1266,
      maxWidth: 480,
    });
    cache.set(key1, "frame-1");
    cache.set(key2, "frame-2");
    inFlight.add(key2);

    const telemetry = new PlaybackFpsTelemetry({ targetFps: 30 });
    telemetry.recordFrameTimestamp(100, 30);
    telemetry.recordFrameTimestamp(200, 30);
    expect(telemetry.getSnapshot().droppedFrames).toBeGreaterThan(0);

    const clearResult = executeMonitorClearPreviewCache({
      frameCache: cache,
      inFlightKeys: inFlight,
      telemetry,
      targetFps: 30,
    });

    expect(clearResult.clearedEntries).toBe(2);
    expect(cache.size).toBe(0);
    expect(inFlight.size).toBe(0);
    expect(clearResult.telemetrySnapshot.status).toBe("idle");
    expect(clearResult.telemetrySnapshot.droppedFrames).toBe(0);
    expect(
      getRecoveryState().toasts.some(
        (toast) =>
          toast.title === "プレビューキャッシュを消去しました" &&
          toast.message?.includes("2 フレーム"),
      ),
    ).toBe(true);
  });
});
