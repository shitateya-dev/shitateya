import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { MediaPoolItem } from "../app/studioTypes";
import { executeThreePointEditOnClient, type StudioStateController } from "../app/useStudioState";
import { getRecoveryState, resetRecoveryStore } from "../features/recovery/recoveryStore";
import { MediaPool } from "../features/timeline/MediaPool";
import { monitorSafeZoneActions } from "../features/timeline/monitorSafeZoneStore";
import { multicamStoreActions } from "../features/timeline/multicamStore";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import { resetAudioMixerState } from "../features/timeline/playbackEngine";
import { executeSourceThreePointEdit } from "../features/timeline/SourceMonitorPanel";
import {
  advanceSourceMonitorPlayhead,
  clearInOut,
  createInitialSourceMonitorState,
  DEFAULT_SOURCE_IMAGE_DURATION_MS,
  formatSourceDurationShort,
  markInAtPlayhead,
  markOutAtPlayhead,
  planThreePointInsertEdit,
  planThreePointOverwriteEdit,
  resolveSourceAssetDurationMs,
  resolveSourceSelectionRange,
  resolveThreePointTargetTrack,
  type SourceMonitorState,
  type ThreePointEditMode,
  type ThreePointEditSource,
  type ThreePointTrackClip,
  updateSourceMonitorDuration,
} from "../features/timeline/sourceMonitorEngine";
import {
  getSourceMonitorStoreSnapshot,
  sourceMonitorStoreActions,
} from "../features/timeline/sourceMonitorStore";
import type {
  MediaAssetDto_Serialize,
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildStudioStub(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  mediaPool: MediaPoolItem[],
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.15",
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
    mediaPool,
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

async function createSourceMonitorFixture() {
  const client = createBrowserStudioClient();
  const created = await client.createProject({
    name: "旅Vlog 3点編集プロジェクト",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const added = await client.addMediaAssets({
    projectId: created.id,
    paths: [
      "/studio/interview_raw_long.mp4",
      "/studio/broll_city_sunset.mp4",
      "/studio/title_card_still.png",
      "/studio/bgm_lofi_chill.mp3",
    ],
  });

  const enrichedAssets: MediaAssetDto_Serialize[] = added.project.mediaPool.map((asset) => {
    if (asset.name === "interview_raw_long.mp4") {
      return { ...asset, durationMs: 20_000, width: 1920, height: 1080, fps: 30 };
    }
    if (asset.name === "broll_city_sunset.mp4") {
      return { ...asset, durationMs: 12_000, width: 1920, height: 1080, fps: 30 };
    }
    if (asset.name === "title_card_still.png") {
      return { ...asset, durationMs: null, width: 1920, height: 1080, fps: null };
    }
    return {
      ...asset,
      durationMs: 30_000,
      waveformPeaks: Array.from(
        { length: 64 },
        (_, i) => 0.25 + 0.55 * Math.abs(Math.sin(i * 0.4)),
      ),
    };
  });

  const project: ProjectSnapshotDto_Serialize = {
    ...added.project,
    mediaPool: enrichedAssets,
  };
  const timeline = await client.getTimeline(project.id);

  const mediaPool: MediaPoolItem[] = enrichedAssets.map((asset) => ({
    id: asset.id,
    name: asset.name,
    kind: asset.kind === "image" ? "photo" : asset.kind === "audio" ? "audio" : "video",
    assetKind: asset.kind,
    sourcePath: asset.path,
    durationMs: asset.durationMs ?? DEFAULT_SOURCE_IMAGE_DURATION_MS,
    resolution: asset.width && asset.height ? `${asset.width}×${asset.height}` : undefined,
    width: asset.width,
    height: asset.height,
    fps: asset.fps,
    suggestedTrackKind: asset.kind === "audio" ? "audio_bgm" : "video",
    accentHex: asset.kind === "audio" ? "#59bf8f" : asset.kind === "image" ? "#ab87e3" : "#63a8eb",
    waveformPeaks: asset.waveformPeaks.map((v) => v ?? 0),
  }));

  return { client, project, timeline, mediaPool };
}

describe("Issue #313: ソースモニター & 3点編集（IN/OUT・範囲再生・割り込み挿入・上書き配置）", () => {
  beforeEach(() => {
    resetAudioMixerState();
    monitorSafeZoneActions.reset();
    multicamStoreActions.reset();
    sourceMonitorStoreActions.reset();
    resetRecoveryStore();
  });

  afterEach(() => {
    sourceMonitorStoreActions.reset();
    multicamStoreActions.reset();
    monitorSafeZoneActions.reset();
    resetRecoveryStore();
  });

  it("シナリオ 1: IN/OUT マーキング・クランプ・解除・範囲再生と静止画/音声の尺計算が安全に機能する", () => {
    expect(resolveSourceAssetDurationMs("image", null)).toBe(DEFAULT_SOURCE_IMAGE_DURATION_MS);
    expect(resolveSourceAssetDurationMs("image", null, 5500)).toBe(5500);
    expect(formatSourceDurationShort(3200)).toBe("00:03.20");
    expect(formatSourceDurationShort(65_430)).toBe("01:05.43");

    let state: SourceMonitorState = {
      ...createInitialSourceMonitorState(),
      assetId: "vid_1",
      assetName: "interview_raw_long.mp4",
      assetKind: "video",
      sourcePath: "/studio/interview_raw_long.mp4",
      durationMs: 20_000,
      playheadMs: 4_800,
    };

    // 初期状態は全体 [0, 20000]
    expect(resolveSourceSelectionRange(state)).toEqual({
      startMs: 0,
      endMs: 20_000,
      durationMs: 20_000,
      hasExplicitIn: false,
      hasExplicitOut: false,
    });

    // IN=4800ms, OUT=8000ms -> 選択尺 3200ms (00:03.20)
    state = markInAtPlayhead(state);
    state = markOutAtPlayhead({ ...state, playheadMs: 8_000 });
    const range = resolveSourceSelectionRange(state);
    expect(range).toMatchObject({
      startMs: 4_800,
      endMs: 8_000,
      durationMs: 3_200,
      hasExplicitIn: true,
      hasExplicitOut: true,
    });
    expect(formatSourceDurationShort(range.durationMs)).toBe("00:03.20");

    // 既存 OUT より後ろへ IN を打つと OUT が安全に解除されて [10000, 20000] になる
    const movedInPastOut = markInAtPlayhead({ ...state, playheadMs: 10_000 });
    expect(movedInPastOut.inMs).toBe(10_000);
    expect(movedInPastOut.outMs).toBeNull();
    expect(resolveSourceSelectionRange(movedInPastOut)).toMatchObject({
      startMs: 10_000,
      endMs: 20_000,
      durationMs: 10_000,
    });

    // 既存 IN より前へ OUT を打つと IN が安全に解除されて [0, 3000] になる
    const movedOutBeforeIn = markOutAtPlayhead({ ...state, playheadMs: 3_000 });
    expect(movedOutBeforeIn.inMs).toBeNull();
    expect(movedOutBeforeIn.outMs).toBe(3_000);

    // 範囲解除で全体へ復帰
    const cleared = clearInOut(state);
    expect(cleared.inMs).toBeNull();
    expect(cleared.outMs).toBeNull();

    // 範囲再生: ループ OFF 時は OUT 点で停止、ループ ON 時は IN 点へ折り返す
    const rangeOnceStep = advanceSourceMonitorPlayhead(
      { ...state, playheadMs: 7_900, loopRange: false, rangePlaybackActive: true },
      250,
      { rangeOnly: true },
    );
    expect(rangeOnceStep).toEqual({ nextMs: 8_000, shouldStop: true });

    const rangeLoopStep = advanceSourceMonitorPlayhead(
      { ...state, playheadMs: 7_900, loopRange: true, rangePlaybackActive: true },
      250,
      { rangeOnly: true },
    );
    expect(rangeLoopStep).toEqual({ nextMs: 4_950, shouldStop: false });

    // 静止画尺の変更時にも IN/OUT と再生位置が新尺内へ安全にクランプされる
    const resizedImage = updateSourceMonitorDuration(
      {
        ...state,
        assetKind: "image",
        durationMs: 6_000,
        playheadMs: 5_500,
        inMs: 1_000,
        outMs: 5_000,
      },
      3_000,
    );
    expect(resizedImage.durationMs).toBe(3_000);
    expect(resizedImage.playheadMs).toBe(3_000);
    expect(resolveSourceSelectionRange(resizedImage)).toMatchObject({
      startMs: 1_000,
      endMs: 3_000,
      durationMs: 2_000,
    });
  });

  it("シナリオ 2: 割り込み挿入（Ripple Insert）が空トラック・クリップ間・既存クリップ途中分割＋後続シフトを正確に計画する", () => {
    const source: ThreePointEditSource = {
      assetId: "asset_broll",
      assetName: "broll_city_sunset.mp4",
      assetKind: "video",
      sourcePath: "/studio/broll_city_sunset.mp4",
      inMs: 2_000,
      outMs: 5_200, // duration = 3200ms
    };

    // 2-1. 空トラックへ挿入
    const emptyPlan = planThreePointInsertEdit({
      existingClips: [],
      playheadMs: 1_000,
      source,
    });
    expect(emptyPlan.split).toBeNull();
    expect(emptyPlan.downstreamMoves).toHaveLength(0);
    expect(emptyPlan.newClip).toMatchObject({
      timelineStartMs: 1_000,
      durationMs: 3_200,
      sourceInMs: 2_000,
      sourceOutMs: 5_200,
    });
    expect(emptyPlan.resultingClips).toHaveLength(1);

    // 2-2. 2つのクリップの間（境界 4000ms）へ挿入 -> 後続クリップのみ +3200ms シフト
    const twoClips: ThreePointTrackClip[] = [
      {
        id: "c1",
        name: "Intro",
        sourcePath: "/a.mp4",
        startMs: 0,
        durationMs: 4_000,
        sourceInMs: 0,
      },
      {
        id: "c2",
        name: "Main",
        sourcePath: "/b.mp4",
        startMs: 4_000,
        durationMs: 5_000,
        sourceInMs: 500,
      },
      {
        id: "c3",
        name: "Outro",
        sourcePath: "/c.mp4",
        startMs: 9_000,
        durationMs: 3_000,
        sourceInMs: 0,
      },
    ];
    const betweenPlan = planThreePointInsertEdit({
      existingClips: twoClips,
      playheadMs: 4_000,
      source,
    });
    expect(betweenPlan.split).toBeNull();
    // 移動順序は衝突防止のため右側（c3 -> c2）の降順
    expect(betweenPlan.downstreamMoves.map((m) => [m.clipId, m.toStartMs])).toEqual([
      ["c3", 12_200],
      ["c2", 7_200],
    ]);
    expect(
      betweenPlan.resultingClips.map((c) => [c.name, c.startMs, c.durationMs, c.sourceInMs]),
    ).toEqual([
      ["Intro", 0, 4_000, 0],
      ["broll_city_sunset.mp4", 4_000, 3_200, 2_000],
      ["Main", 7_200, 5_000, 500],
      ["Outro", 12_200, 3_000, 0],
    ]);

    // 2-3. 既存クリップ c2 [4000..9000) の途中 6000ms へ割り込み挿入 -> c2 を分割し右半身と c3 を +3200ms シフト
    const midSplitPlan = planThreePointInsertEdit({
      existingClips: twoClips,
      playheadMs: 6_000,
      source,
    });
    expect(midSplitPlan.split).toMatchObject({
      clipId: "c2",
      splitAtMs: 6_000,
    });
    expect(midSplitPlan.downstreamMoves[0]).toMatchObject({ clipId: "c3", toStartMs: 12_200 });
    expect(midSplitPlan.downstreamMoves[1]).toMatchObject({
      clipId: midSplitPlan.split?.expectedRightClipId,
      toStartMs: 9_200,
    });
    expect(midSplitPlan.resultingClips.map((c) => [c.startMs, c.durationMs, c.sourceInMs])).toEqual(
      [
        [0, 4_000, 0],
        [4_000, 2_000, 500], // c2 左半身
        [6_000, 3_200, 2_000], // 新規挿入クリップ
        [9_200, 3_000, 2_500], // c2 右半身（sourceInMs = 500 + 2000）
        [12_200, 3_000, 0], // c3 後続シフト
      ],
    );
  });

  it("シナリオ 3: 上書き配置（Overwrite）が部分重複トリム・完全包含削除・包含クリップ中抜き分割を後続位置不変で計画する", () => {
    const source: ThreePointEditSource = {
      assetId: "asset_cutaway",
      assetName: "broll_city_sunset.mp4",
      assetKind: "video",
      sourcePath: "/studio/broll_city_sunset.mp4",
      inMs: 1_500,
      outMs: 5_500, // duration = 4000ms
    };

    // 3-1. 左部分重複(c1) + 完全包含(c2) + 右部分重複(c3) + 後続無関係(c4) を一括上書き [2000..6000)
    const multiClips: ThreePointTrackClip[] = [
      {
        id: "c1",
        name: "Clip1",
        sourcePath: "/1.mp4",
        startMs: 0,
        durationMs: 3_000,
        sourceInMs: 0,
      },
      {
        id: "c2",
        name: "Clip2",
        sourcePath: "/2.mp4",
        startMs: 3_000,
        durationMs: 2_000,
        sourceInMs: 100,
      },
      {
        id: "c3",
        name: "Clip3",
        sourcePath: "/3.mp4",
        startMs: 5_000,
        durationMs: 3_000,
        sourceInMs: 200,
      },
      {
        id: "c4",
        name: "Clip4",
        sourcePath: "/4.mp4",
        startMs: 8_000,
        durationMs: 2_000,
        sourceInMs: 0,
      },
    ];
    const multiPlan = planThreePointOverwriteEdit({
      existingClips: multiClips,
      playheadMs: 2_000,
      source,
    });
    expect(multiPlan.removeClipIds).toEqual(["c2"]);
    expect(multiPlan.enclosingSplitTrim).toBeNull();
    expect(multiPlan.trimOperations).toEqual([
      { clipId: "c1", startMs: 0, durationMs: 2_000, sourceInMs: 0 },
      { clipId: "c3", startMs: 6_000, durationMs: 2_000, sourceInMs: 1_200 }, // 200 + (6000-5000)
    ]);
    // 後続 c4 は startMs=8000 のまま一切動かない
    expect(
      multiPlan.resultingClips.map((c) => [c.id, c.startMs, c.durationMs, c.sourceInMs]),
    ).toEqual([
      ["c1", 0, 2_000, 0],
      ["src_ovw_asset_cutaway", 2_000, 4_000, 1_500],
      ["c3", 6_000, 2_000, 1_200],
      ["c4", 8_000, 2_000, 0],
    ]);

    // 3-2. 1本の長い包含クリップ [0..10000) の中央 [3000..7000) を上書き中抜き
    const enclosingClips: ThreePointTrackClip[] = [
      {
        id: "long_1",
        name: "LongTake",
        sourcePath: "/long.mp4",
        startMs: 0,
        durationMs: 10_000,
        sourceInMs: 500,
      },
      {
        id: "after_1",
        name: "After",
        sourcePath: "/after.mp4",
        startMs: 10_000,
        durationMs: 2_000,
        sourceInMs: 0,
      },
    ];
    const enclosingPlan = planThreePointOverwriteEdit({
      existingClips: enclosingClips,
      playheadMs: 3_000,
      source,
    });
    expect(enclosingPlan.removeClipIds).toEqual([]);
    expect(enclosingPlan.trimOperations).toEqual([]);
    expect(enclosingPlan.enclosingSplitTrim).toMatchObject({
      clipId: "long_1",
      splitAtMs: 3_000,
      rightTrimStartMs: 7_000,
      rightTrimDurationMs: 3_000,
      rightTrimSourceInMs: 7_500, // 500 + (7000 - 0)
    });
    expect(
      enclosingPlan.resultingClips.map((c) => [c.startMs, c.durationMs, c.sourceInMs]),
    ).toEqual([
      [0, 3_000, 500],
      [3_000, 4_000, 1_500],
      [7_000, 3_000, 7_500],
      [10_000, 2_000, 0],
    ]);
  });

  it("シナリオ 4: MediaPool からソースモニターへ素材を読み込み、プログラム/ソース/2画面モード切替と日本語操作UIが正しく描画される", async () => {
    const { project, timeline, mediaPool } = await createSourceMonitorFixture();
    const videoItem = mediaPool[0];
    const audioItem = mediaPool[3];
    const studio = buildStudioStub(project, timeline, mediaPool, { viewportWidth: 1920 });

    // 1. 初期状態はプログラムモニター（1280×720 を圧迫しない既定構成）＋ モード切替ピル表示
    const defaultProgramHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(defaultProgramHtml).toContain('data-view-mode="program"');
    expect(defaultProgramHtml).toContain('data-testid="monitor-view-mode-program"');
    expect(defaultProgramHtml).toContain('data-testid="monitor-view-mode-source"');
    expect(defaultProgramHtml).toContain('data-testid="monitor-view-mode-dual"');
    expect(defaultProgramHtml).toContain("プログラム");
    expect(defaultProgramHtml).toContain("ソース");
    expect(defaultProgramHtml).toContain("2画面");
    expect(defaultProgramHtml).toContain('data-testid="monitor-stage"');
    expect(defaultProgramHtml).not.toContain('data-testid="source-monitor-panel"');

    // 2. MediaPool 各素材行にソースモニター確認ボタンが描画される
    const mediaPoolHtml = renderToStaticMarkup(createElement(MediaPool, { studio }));
    expect(mediaPoolHtml).toContain(`data-testid="media-source-preview-${videoItem.id}"`);
    expect(mediaPoolHtml).toContain(`data-testid="media-source-preview-${audioItem.id}"`);

    // 3. 動画素材をソースモニターへ読込 -> IN=2000ms / OUT=5200ms（選択尺 00:03.20）でソース単体モード描画
    sourceMonitorStoreActions.loadAsset({
      assetId: videoItem.id,
      assetName: videoItem.name,
      kind: videoItem.kind,
      sourcePath: videoItem.sourcePath,
      durationMs: videoItem.durationMs,
      switchDisplayMode: "source",
    });
    sourceMonitorStoreActions.setPlayheadMs(2_000);
    sourceMonitorStoreActions.markIn();
    sourceMonitorStoreActions.setPlayheadMs(5_200);
    sourceMonitorStoreActions.markOut();

    const sourceModeHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(sourceModeHtml).toContain('data-view-mode="source"');
    expect(sourceModeHtml).toContain('data-testid="monitor-source-viewport"');
    expect(sourceModeHtml).toContain('data-testid="source-monitor-panel"');
    expect(sourceModeHtml).toContain('data-testid="source-overlay-badge"');
    expect(sourceModeHtml).not.toContain(">SOURCE<");
    expect(sourceModeHtml).toContain('data-testid="source-monitor-range-highlight"');
    expect(sourceModeHtml).toContain("選択尺 00:03.20");
    expect(sourceModeHtml).toContain("範囲再生");
    expect(sourceModeHtml).toContain("IN設定 (I)");
    expect(sourceModeHtml).toContain("OUT設定 (O)");
    expect(sourceModeHtml).toContain("範囲解除");
    expect(sourceModeHtml).toContain("割り込み挿入 (F9)");
    expect(sourceModeHtml).toContain("上書き配置 (F10)");

    // 4. 2画面モードへ切替 -> 左にソースモニター・右にプログラムモニターが並列描画される
    sourceMonitorStoreActions.setDisplayMode("dual");
    const dualModeHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(dualModeHtml).toContain('data-view-mode="dual"');
    expect(dualModeHtml).toContain('data-testid="monitor-dual-viewport"');
    expect(dualModeHtml).toContain('data-testid="source-monitor-panel"');
    expect(dualModeHtml).toContain('data-testid="monitor-dual-program-pane"');
    expect(dualModeHtml).toContain('data-testid="monitor-stage"');
    expect(dualModeHtml).not.toContain(">SOURCE<");

    // 4.5 (Issue #342): ノートPC 1280×720 の2画面表示で静止画素材を読み込んでも配置尺（2秒/4秒/6秒/10秒）と日本語「ソース」バッジが表示される
    const stillItem = mediaPool[2];
    sourceMonitorStoreActions.loadAsset({
      assetId: stillItem.id,
      assetName: stillItem.name,
      kind: stillItem.kind,
      sourcePath: stillItem.sourcePath,
      durationMs: stillItem.durationMs,
      switchDisplayMode: "dual",
    });
    const laptopStudio = buildStudioStub(project, timeline, mediaPool, {
      density: "laptop",
      viewportWidth: 1280,
    });
    const laptopDualStillHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: laptopStudio }),
    );
    expect(laptopDualStillHtml).toContain('data-testid="source-image-duration-presets"');
    expect(laptopDualStillHtml).toContain(">2秒<");
    expect(laptopDualStillHtml).toContain(">4秒<");
    expect(laptopDualStillHtml).toContain(">6秒<");
    expect(laptopDualStillHtml).toContain(">10秒<");
    expect(laptopDualStillHtml).not.toContain(">2s<");
    expect(laptopDualStillHtml).not.toContain(">SOURCE<");

    // 5. 音声素材を読み込むと波形ステージ + 配置先トラック A1 が選ばれる
    sourceMonitorStoreActions.loadAsset({
      assetId: audioItem.id,
      assetName: audioItem.name,
      kind: audioItem.kind,
      sourcePath: audioItem.sourcePath,
      durationMs: audioItem.durationMs,
      switchDisplayMode: "source",
    });
    const audioTarget = resolveThreePointTargetTrack(timeline.tracks, "audio", "v1");
    expect(audioTarget?.id).toBe("a_bgm");
    const audioSourceHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(audioSourceHtml).toContain('data-testid="source-monitor-audio-stage"');
    expect(audioSourceHtml).toContain("配置先 A1");
  });

  it("シナリオ 5: 実タイムラインクライアントに対して割り込み挿入（途中分割＋シフト）・上書き配置（中抜き）・音声3点挿入が即座に反映される", async () => {
    const {
      client,
      project,
      timeline: initialTimeline,
      mediaPool,
    } = await createSourceMonitorFixture();
    let currentTimeline = initialTimeline;
    let currentPlayheadMs = 0;

    // まず既存クリップを 2 本配置: [0..6000] と [6000..10000]
    currentTimeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      placementMode: "append",
      items: [
        { assetId: mediaPool[0].id, name: "Base_A", durationMs: 6_000 },
        { assetId: mediaPool[0].id, name: "Base_B", durationMs: 4_000 },
      ],
    });

    const applySpy = vi.fn(
      async (
        mode: ThreePointEditMode,
        source: ThreePointEditSource,
        options?: { readonly trackId?: string | null; readonly playheadMs?: number },
      ) => {
        const res = await executeThreePointEditOnClient({
          client,
          project,
          timeline: currentTimeline,
          mode,
          playheadMs: options?.playheadMs ?? currentPlayheadMs,
          source,
          targetTrackId: options?.trackId ?? "v1",
        });
        if (!res) return null;
        currentTimeline = res.timeline;
        currentPlayheadMs = res.endMs;
        return res;
      },
    );

    const makeStudio = () =>
      buildStudioStub(project, currentTimeline, mediaPool, {
        playheadMs: currentPlayheadMs,
        applyThreePointEdit: applySpy,
      });

    // 1. ソースモニターへ B-roll を読み込み、IN=2000 / OUT=5200 (3200ms) を指定
    const broll = mediaPool[1];
    sourceMonitorStoreActions.loadAsset({
      assetId: broll.id,
      assetName: broll.name,
      kind: broll.kind,
      sourcePath: broll.sourcePath,
      durationMs: broll.durationMs,
      switchDisplayMode: "dual",
    });
    sourceMonitorStoreActions.markIn(2_000);
    sourceMonitorStoreActions.markOut(5_200);

    // 2. タイムライン playhead=3000ms（Base_A のど真ん中）で「割り込み挿入 (F9)」を実行
    currentPlayheadMs = 3_000;
    const insertResult = await executeSourceThreePointEdit({
      studio: makeStudio(),
      mode: "insert",
      sourceState: getSourceMonitorStoreSnapshot().source,
      targetTrackId: "v1",
    });
    expect(insertResult).not.toBeNull();
    expect(insertResult?.startMs).toBe(3_000);
    expect(insertResult?.endMs).toBe(6_200);
    expect(currentPlayheadMs).toBe(6_200);

    const v1AfterInsert = currentTimeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1AfterInsert).toHaveLength(4);
    expect(v1AfterInsert.map((c) => [c.startMs, c.durationMs, c.sourceInMs])).toEqual([
      [0, 3_000, 0], // Base_A 左
      [3_000, 3_200, 2_000], // 割り込み挿入 B-roll
      [6_200, 3_000, 3_000], // Base_A 右（シフト済み）
      [9_200, 4_000, 0], // Base_B（シフト済み）
    ]);
    expect(currentTimeline.totalDurationMs).toBe(13_200);

    // 3. 静止画タイトル（デフォルト 4000ms を 2000ms にトリム指定）を playhead=1000ms へ「上書き配置 (F10)」
    const still = mediaPool[2];
    sourceMonitorStoreActions.loadAsset({
      assetId: still.id,
      assetName: still.name,
      kind: still.kind,
      sourcePath: still.sourcePath,
      durationMs: still.durationMs,
    });
    sourceMonitorStoreActions.markIn(500);
    sourceMonitorStoreActions.markOut(2_500); // duration 2000ms
    currentPlayheadMs = 1_000;

    const overwriteResult = await executeSourceThreePointEdit({
      studio: makeStudio(),
      mode: "overwrite",
      sourceState: getSourceMonitorStoreSnapshot().source,
      targetTrackId: "v1",
    });
    expect(overwriteResult).not.toBeNull();
    const v1AfterOverwrite = currentTimeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    // [0..3000) の [1000..3000) が上書きされ、後続の 3000 / 6200 / 9200 は一切ずれない
    expect(v1AfterOverwrite.map((c) => [c.startMs, c.durationMs, c.sourceInMs])).toEqual([
      [0, 1_000, 0], // Base_A 左が 1000ms にトリム
      [1_000, 2_000, 500], // 上書き配置された静止画
      [3_000, 3_200, 2_000], // 位置不変
      [6_200, 3_000, 3_000], // 位置不変
      [9_200, 4_000, 0], // 位置不変
    ]);
    expect(currentTimeline.totalDurationMs).toBe(13_200);

    // 4. 音声素材をソースモニターで IN=5000 / OUT=9500 (4500ms) に指定し、A1 BGM トラックへ割り込み挿入
    const bgm = mediaPool[3];
    sourceMonitorStoreActions.loadAsset({
      assetId: bgm.id,
      assetName: bgm.name,
      kind: bgm.kind,
      sourcePath: bgm.sourcePath,
      durationMs: bgm.durationMs,
    });
    sourceMonitorStoreActions.markIn(5_000);
    sourceMonitorStoreActions.markOut(9_500);
    currentPlayheadMs = 1_500;

    const audioInsertResult = await executeSourceThreePointEdit({
      studio: makeStudio(),
      mode: "insert",
      sourceState: getSourceMonitorStoreSnapshot().source,
    });
    expect(audioInsertResult?.trackId).toBe("a_bgm");
    const aBgmClips = currentTimeline.tracks.find((t) => t.id === "a_bgm")?.clips ?? [];
    expect(aBgmClips).toHaveLength(1);
    expect(aBgmClips[0]).toMatchObject({
      name: bgm.name,
      startMs: 1_500,
      durationMs: 4_500,
      sourceInMs: 5_000,
    });

    // 成功トーストが3回発行され、いずれもタイムライン見出しと一致した日本語トラック名で通知される（Issue #342）
    const toasts = getRecoveryState().toasts;
    expect(toasts).toHaveLength(3);
    expect(toasts.every((t) => t.severity === "success")).toBe(true);
    expect(insertResult?.trackName).toBe("V1 メイン映像");
    expect(overwriteResult?.trackName).toBe("V1 メイン映像");
    expect(audioInsertResult?.trackName).toBe("A1 BGM");
    expect(toasts[0]?.message).toContain("V1 メイン映像");
    expect(toasts[1]?.message).toContain("V1 メイン映像");
    expect(toasts[2]?.message).toContain("A1 BGM");
    expect(toasts.every((t) => !t.message.includes("Video 1"))).toBe(true);
  });
});
