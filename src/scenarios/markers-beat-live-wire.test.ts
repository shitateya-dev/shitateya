import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { LayoutDensity } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { resetCompoundSequenceState } from "../features/timeline/compoundSequenceStore";
import {
  createMultiTrackMarkersToolbarActions,
  MultiTrackTimeline,
} from "../features/timeline/MultiTrackTimeline";
import { resetAudioMixerState } from "../features/timeline/playbackEngine";
import { resetProEditsState } from "../features/timeline/proEditsStore";
import { timelineEditingStoreActions } from "../features/timeline/timelineEditingMath";
import { getMarkerColorMeta } from "../features/timeline/timelineMarkersBeat";
import {
  getTimelineMarkersState,
  getTimelineMarkersStorageKey,
  resolveTimelineClipDragSnap,
  resolveTimelineScrubSnap,
  timelineMarkersStoreActions,
} from "../features/timeline/timelineMarkersStore";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

function buildMockStudio(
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

async function createTimelineFixture(
  projectName = "Markers_Beat_Live_Wire",
  client = createBrowserStudioClient(),
) {
  const project = await client.createProject({
    name: projectName,
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const added = await client.addMediaAssets({
    projectId: project.id,
    paths: ["/media/mv_intro.mp4", "/media/mv_chorus.mp4", "/media/mv_bgm_120bpm.wav"],
  });
  const [introAsset, chorusAsset, bgmAsset] = added.addedAssets;

  let timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v1",
    items: [
      { assetId: introAsset.id, durationMs: 4000 },
      { assetId: chorusAsset.id, durationMs: 8000 },
    ],
    placementMode: "append",
  });
  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_bgm",
    items: [{ assetId: bgmAsset.id, durationMs: 12_000 }],
    placementMode: "append",
  });

  return { project: added.project, timeline };
}

describe("Issue #171 第2弾: MultiTrackTimeline マーカーピン・BPM ビートグリッド・拍スナップ・ドロワー統合シナリオ", () => {
  let memoryStorage: MemoryStorage;

  beforeEach(() => {
    memoryStorage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
    timelineMarkersStoreActions.reset({ clearStorage: true });
    resetCompoundSequenceState();
    timelineEditingStoreActions.resetTimelineEditingSession();
    resetAudioMixerState();
    resetProEditsState();
  });

  afterEach(() => {
    timelineMarkersStoreActions.reset({ clearStorage: true });
    resetCompoundSequenceState();
    timelineEditingStoreActions.resetTimelineEditingSession();
    resetAudioMixerState();
    resetProEditsState();
  });

  it("シナリオ 1: ツールバーから色分けマーカーを追加するとルーラー上にピンと縦ガイドが描画され、ピンクリックや前後ジャンプで再生位置が移動する", async () => {
    const { project, timeline } = await createTimelineFixture("Marker_Pin_Seek_Scenario");
    let playheadMs = 2400;
    const setPlayheadMs = vi.fn((nextMs: number) => {
      playheadMs = nextMs;
    });

    const getToolbarActions = () =>
      createMultiTrackMarkersToolbarActions({
        projectId: project.id,
        playheadMs,
        totalDurationMs: 24_000,
        onSeekMs: setPlayheadMs,
      });

    // 1) ツールバーの「+ マーカー (M)」相当操作で色・メモ付きのマーカーを 2 件追加
    const mIntro = getToolbarActions().addMarkerAtPlayhead({
      name: "Aメロ切替",
      note: "ドラムインに合わせる",
      color: "red",
      isChapter: true,
    });
    playheadMs = 8000;
    const mChorus = getToolbarActions().addMarkerAtPlayhead({
      name: "サビ爆発カット",
      note: "白フラッシュ演出",
      color: "purple",
      isChapter: false,
    });

    // 2) MultiTrackTimeline の描画にルーラーピン・色コード・ツールチップ・前後ジャンプ・ドロワートグルが反映される
    const densities: readonly LayoutDensity[] = ["desktop", "laptop", "compact"];
    for (const density of densities) {
      const studio = buildMockStudio(project, timeline, {
        density,
        viewportWidth: density === "desktop" ? 1920 : density === "laptop" ? 1366 : 960,
        playheadMs,
        setPlayheadMs,
      });
      const html = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));

      expect(html).toContain('data-testid="add-marker-btn"');
      expect(html).toContain('data-testid="timeline-marker-jump-prev"');
      expect(html).toContain('data-testid="timeline-marker-jump-next"');
      expect(html).toContain('data-testid="toggle-markers-beat-panel"');
      expect(html).toContain("マーカー・拍");

      // ルーラー上に色分けダイヤピンと縦ガイドが描画され、ホバーツールチップに名前・メモが入る
      expect(html).toContain(`data-testid="ruler-marker-pin-${mIntro.id}"`);
      expect(html).toContain('data-ruler-marker-color="red"');
      expect(html).toContain('data-ruler-marker-chapter="true"');
      expect(html).toContain(getMarkerColorMeta("red").hex);
      expect(html).toContain("Aメロ切替");
      expect(html).toContain("ドラムインに合わせる");

      expect(html).toContain(`data-testid="ruler-marker-pin-${mChorus.id}"`);
      expect(html).toContain('data-ruler-marker-color="purple"');
      expect(html).toContain(getMarkerColorMeta("purple").hex);
      expect(html).toContain("サビ爆発カット");
      expect(html).toContain("白フラッシュ演出");
      expect(html).toContain(`data-testid="timeline-marker-line-${mIntro.id}"`);
      expect(html).toContain(`data-testid="timeline-marker-line-${mChorus.id}"`);
    }

    // 3) ルーラー上のマーカーピンをクリックすると対象マーカー時刻へプレイヘッドがシークする
    const clicked = getToolbarActions().clickMarkerPin(mIntro.id);
    expect(clicked?.id).toBe(mIntro.id);
    expect(playheadMs).toBe(2400);
    expect(setPlayheadMs).toHaveBeenCalledWith(2400);

    // 4) ツールバーの次/前マーカー移動ボタンでマーカー間を即座に往復できる
    const jumpedNext = getToolbarActions().jumpToNextMarker();
    expect(jumpedNext?.id).toBe(mChorus.id);
    expect(playheadMs).toBe(8000);

    const jumpedPrev = getToolbarActions().jumpToPrevMarker();
    expect(jumpedPrev?.id).toBe(mIntro.id);
    expect(playheadMs).toBe(2400);
  });

  it("シナリオ 2: BPM ビートグリッドを有効化すると強拍/弱拍の縦ガイド線がトラック面へ透過描画され、スクラブとクリップ移動が拍・マーカーへ吸着する", async () => {
    const { project, timeline } = await createTimelineFixture("Beat_Grid_Snap_Scenario");
    timelineMarkersStoreActions.activateProject(project.id);

    // 初期状態（ビートグリッド OFF）ではオーバーレイを描画しない
    const studioOff = buildMockStudio(project, timeline, { playheadMs: 1000 });
    const htmlOff = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio: studioOff }));
    expect(htmlOff).not.toContain('data-testid="timeline-beat-grid-overlay"');

    // 1) 120 BPM (500ms/拍)・4/4 拍子・オフセット 0ms でビートグリッドを ON にし、マーカーも 1 件配置
    timelineMarkersStoreActions.patchBeatConfig({
      enabled: true,
      bpm: 120,
      offsetMs: 0,
      timeSignatureNumerator: 4,
      snapToBeat: true,
      snapThresholdMs: 100,
    });
    const { added: dropMarker } = timelineMarkersStoreActions.addMarker({
      timeMs: 3250,
      name: "ブレイクポイント",
      color: "cyan",
    });

    // 2) トラックキャンバス全体に pointer-events-none の強拍 (downbeat) / 弱拍 (beat) 縦線とルーラー目盛りが描画される
    const studioOn = buildMockStudio(project, timeline, { playheadMs: 1000, snapEnabled: true });
    const htmlOn = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio: studioOn }));

    expect(htmlOn).toContain('data-testid="timeline-beat-grid-overlay"');
    expect(htmlOn).toContain('data-bpm="120"');
    expect(htmlOn).toContain('data-time-signature="4/4"');
    expect(htmlOn).toContain('data-testid="beat-grid-downbeat-0"');
    expect(htmlOn).toContain('data-testid="beat-grid-downbeat-1"');
    expect(htmlOn).toContain('data-testid="beat-grid-beat-0-1"');
    expect(htmlOn).toContain('data-beat-tick="downbeat"');
    expect(htmlOn).toContain('data-beat-tick="beat"');
    expect(htmlOn).toContain('data-testid="ruler-beat-downbeat-0"');
    // 強拍が弱拍より明るく描画されていること
    expect(htmlOn).toContain("rgba(255, 255, 255, 0.18)");
    expect(htmlOn).toContain("rgba(255, 255, 255, 0.07)");

    // 3) ルーラースクラブ時の吸着検証: 強拍 (2000ms)・弱拍 (1500ms)・マーカー (3250ms) へ綺麗にスナップする
    const state = getTimelineMarkersState();
    const scrubToDownbeat = resolveTimelineScrubSnap({
      rawMs: 1960,
      totalDurationMs: 20_000,
      snapEnabled: true,
      baseSnapPoints: [],
      baseThresholdMs: 90,
      markers: state.markers,
      beatConfig: state.beatConfig,
    });
    expect(scrubToDownbeat.kind).toBe("downbeat");
    expect(scrubToDownbeat.snappedMs).toBe(2000);
    expect(scrubToDownbeat.guideMs).toBe(2000);

    const scrubToMarker = resolveTimelineScrubSnap({
      rawMs: 3290,
      totalDurationMs: 20_000,
      snapEnabled: true,
      baseSnapPoints: [],
      baseThresholdMs: 90,
      markers: state.markers,
      beatConfig: state.beatConfig,
    });
    expect(scrubToMarker.kind).toBe("marker");
    expect(scrubToMarker.snappedMs).toBe(dropMarker.timeMs);

    // 4) クリップ移動ドラッグ時の吸着検証: 開始端が強拍 (4000ms) に吸着し、スナップ OFF 時はそのままの位置を維持
    const dragToDownbeat = resolveTimelineClipDragSnap({
      rawStartMs: 4045,
      clipDurationMs: 3000,
      totalDurationMs: 20_000,
      snapEnabled: true,
      baseSnapPoints: [0],
      baseThresholdMs: 120,
      markers: state.markers,
      beatConfig: state.beatConfig,
    });
    expect(dragToDownbeat.kind).toBe("downbeat");
    expect(dragToDownbeat.snappedMs).toBe(4000);
    expect(dragToDownbeat.guideMs).toBe(4000);

    // クリップ終了端 (rawStartMs + 2400 = 5970ms -> 6000ms 強拍) への吸着も機能する
    const dragEndToDownbeat = resolveTimelineClipDragSnap({
      rawStartMs: 3570,
      clipDurationMs: 2400,
      totalDurationMs: 20_000,
      snapEnabled: true,
      baseSnapPoints: [],
      baseThresholdMs: 120,
      markers: state.markers,
      beatConfig: state.beatConfig,
    });
    expect(dragEndToDownbeat.kind).toBe("downbeat");
    expect(dragEndToDownbeat.snappedMs).toBe(3600);
    expect(dragEndToDownbeat.guideMs).toBe(6000);

    // スナップ無効時は吸着せず素の位置を返す
    const dragSnapDisabled = resolveTimelineClipDragSnap({
      rawStartMs: 4045,
      clipDurationMs: 3000,
      totalDurationMs: 20_000,
      snapEnabled: false,
      baseSnapPoints: [0],
      baseThresholdMs: 120,
      markers: state.markers,
      beatConfig: state.beatConfig,
    });
    expect(dragSnapDisabled.kind).toBe("none");
    expect(dragSnapDisabled.snappedMs).toBe(4045);
    expect(dragSnapDisabled.guideMs).toBeNull();
  });

  it("シナリオ 3: 「マーカー・拍」ドロワーを開くと YouTube チャプター警告と準拠出力が確認でき、マーカーと BPM 設定がプロジェクトごとに永続化され再描画後も復元される", async () => {
    const sharedClient = createBrowserStudioClient();
    const { project, timeline } = await createTimelineFixture(
      "Youtube_Chapters_Persist_Scenario",
      sharedClient,
    );
    const { project: otherProject, timeline: otherTimeline } = await createTimelineFixture(
      "Isolated_Other_Project",
      sharedClient,
    );
    expect(otherProject.id).not.toBe(project.id);

    timelineMarkersStoreActions.activateProject(project.id);

    // 1) 00:00 不足・3件未満のチャプターを 1 件追加し、ドロワーを開く
    timelineMarkersStoreActions.addMarker({
      timeMs: 15_000,
      name: "本編パート",
      color: "blue",
      isChapter: true,
    });
    timelineMarkersStoreActions.setPanelOpen(true);

    const studioWithWarnings = buildMockStudio(project, timeline, { playheadMs: 15_000 });
    const warningHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: studioWithWarnings }),
    );

    expect(warningHtml).toContain('data-testid="markers-beat-drawer"');
    expect(warningHtml).toContain('data-testid="markers-beat-panel"');
    expect(warningHtml).toContain('data-testid="youtube-chapters-warnings"');
    expect(warningHtml).toContain("00:00");
    expect(warningHtml).toContain("3 件以上");
    expect(warningHtml).toContain("00:15 本編パート");

    // 2) 00:00 と 00:35 のチャプターを追加して YouTube 準拠を満たし、BPM も 128 に設定
    timelineMarkersStoreActions.addMarker({
      timeMs: 0,
      name: "イントロダクション",
      color: "green",
      isChapter: true,
    });
    timelineMarkersStoreActions.addMarker({
      timeMs: 35_000,
      name: "まとめと次回予告",
      color: "orange",
      isChapter: true,
    });
    timelineMarkersStoreActions.patchBeatConfig({
      enabled: true,
      bpm: 128,
      timeSignatureNumerator: 4,
    });

    const storageKey = getTimelineMarkersStorageKey(project.id);
    const savedRaw = memoryStorage.getItem(storageKey);
    expect(savedRaw).not.toBeNull();
    expect(savedRaw).toContain("イントロダクション");
    expect(savedRaw).toContain("128");

    // 3) ページ再読込を模擬: インメモリ状態を初期化 (storage 保持) したうえで再ハイドレート＆再描画
    timelineMarkersStoreActions.reset({ clearStorage: false });
    expect(getTimelineMarkersState().markers).toHaveLength(0);

    timelineMarkersStoreActions.hydrateFromStorage(project.id);
    timelineMarkersStoreActions.setPanelOpen(true);

    const restoredHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: buildMockStudio(project, timeline, { playheadMs: 0 }),
      }),
    );

    expect(restoredHtml).toContain('data-testid="markers-beat-drawer"');
    expect(restoredHtml).toContain("準拠 (3件)");
    expect(restoredHtml).toContain("00:00 イントロダクション");
    expect(restoredHtml).toContain("00:15 本編パート");
    expect(restoredHtml).toContain("00:35 まとめと次回予告");
    expect(restoredHtml).not.toContain('data-testid="youtube-chapters-warnings"');
    expect(restoredHtml).toContain('data-bpm="128"');

    // 4) 別プロジェクトを描画した際はプロジェクト間でマーカー・BPM 設定が混ざらない
    const otherProjectHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: buildMockStudio(otherProject, otherTimeline, { playheadMs: 0 }),
      }),
    );
    expect(otherProjectHtml).not.toContain("イントロダクション");
    expect(otherProjectHtml).not.toContain('data-testid="timeline-beat-grid-overlay"');
  });
});
