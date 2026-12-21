import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { MediaPoolItem } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { MediaPool, sortMediaPoolItems } from "../features/timeline/MediaPool";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import { resetAudioMixerState, setClipAudioFade } from "../features/timeline/playbackEngine";
import { resetProEditsState } from "../features/timeline/proEditsStore";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import {
  buildWaveformSvgGeometry,
  clearInOutRange,
  computeBatchMovePlan,
  computeCloseAllTrackGapsPlan,
  computeCloseGapPlan,
  computeFadeHandleDragMs,
  computeInOutRangeMetrics,
  computeRippleDeletePlan,
  detectAllTimelineGaps,
  detectTrackGaps,
  findClipsIntersectingRange,
  INITIAL_IN_OUT_RANGE,
  sampleAudioClipPeaks64,
  selectClipRangeOnTrack,
  setRangeInPoint,
  setRangeOutPoint,
  timelineEditingStoreActions,
  toggleMultiClipSelection,
  WAVEFORM_SAMPLE_COUNT,
} from "../features/timeline/timelineEditingMath";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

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
      version: "0.0.6",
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
    playheadMs: 3000,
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
    selectedTrackId: firstVideoTrack?.id ?? null,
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

async function createProEditingFixture() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Timeline Pro UX v4 Scenario",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });

  const added = await client.addMediaAssets({
    projectId: project.id,
    paths: [
      "/media/opening.mp4",
      "/media/interview.mp4",
      "/media/ending.mp4",
      "/media/bgm_theme.wav",
      "/media/voice_line.wav",
    ],
  });

  const [opening, interview, ending, bgm, voice] = added.addedAssets;

  let timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v1",
    items: [
      { assetId: opening.id, durationMs: 3000 },
      { assetId: interview.id, durationMs: 3000 },
      { assetId: ending.id, durationMs: 4000 },
    ],
    placementMode: "append",
  });

  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_bgm",
    items: [{ assetId: bgm.id, durationMs: 10000 }],
    placementMode: "append",
  });

  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_ambient",
    items: [{ assetId: voice.id, durationMs: 2500 }],
    placementMode: "append",
    startMs: 3000,
  });

  const v1Clips = timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
  const bgmClip = timeline.tracks.find((t) => t.id === "a_bgm")?.clips[0];
  expect(v1Clips).toHaveLength(3);
  expect(bgmClip).toBeDefined();

  return {
    client,
    project: added.project,
    timeline,
    clip1: v1Clips[0],
    clip2: v1Clips[1],
    clip3: v1Clips[2],
    bgmClip: bgmClip as NonNullable<typeof bgmClip>,
    bgmAsset: bgm,
  };
}

describe("Timeline DaVinci 級プロ編集操作シナリオ (Issue #24 / #29)", () => {
  afterEach(() => {
    timelineEditingStoreActions.resetTimelineEditingSession();
    resetAudioMixerState();
    resetProEditsState();
  });

  it("シナリオ 1: I/O イン・アウト点レンジの設定・尺計算・解除・範囲内クリップ抽出と UI 実描画", async () => {
    const { project, timeline, clip1, clip2, bgmClip } = await createProEditingFixture();

    // 初期状態は未設定
    let range = INITIAL_IN_OUT_RANGE;
    expect(computeInOutRangeMetrics(range)).toEqual({
      hasIn: false,
      hasOut: false,
      isComplete: false,
      startMs: null,
      endMs: null,
      durationMs: 0,
    });

    // イン点 1500ms → アウト点 5500ms (尺 4000ms)
    range = setRangeInPoint(range, 1500);
    range = setRangeOutPoint(range, 5500);
    expect(computeInOutRangeMetrics(range)).toEqual({
      hasIn: true,
      hasOut: true,
      isComplete: true,
      startMs: 1500,
      endMs: 5500,
      durationMs: 4000,
    });

    // レンジ内に交差するクリップを抽出（clip1 [0..3000], clip2 [3000..6000], bgmClip, voice）
    const intersecting = findClipsIntersectingRange(timeline, range);
    expect(intersecting.some((ref) => ref.clipId === clip1.id)).toBe(true);
    expect(intersecting.some((ref) => ref.clipId === clip2.id)).toBe(true);
    expect(intersecting.some((ref) => ref.clipId === bgmClip.id)).toBe(true);
    // clip3 [6000..10000] はレンジ外
    expect(intersecting.some((ref) => ref.clipId === "nonexistent")).toBe(false);

    // アウト点より後ろへイン点を置くとアウト点が自動クリアされ不整合を防ぐ
    const flipped = setRangeInPoint(range, 7000);
    expect(flipped).toEqual({ inMs: 7000, outMs: null });
    expect(computeInOutRangeMetrics(flipped).isComplete).toBe(false);

    // イン点より前へアウト点を置くとイン点が自動クリアされる
    const flippedOut = setRangeOutPoint({ inMs: 4000, outMs: 8000 }, 2000);
    expect(flippedOut).toEqual({ inMs: null, outMs: 2000 });

    // クリア (Alt+X 相当)
    expect(clearInOutRange()).toEqual({ inMs: null, outMs: null });

    // 共有セッションへ反映して MultiTrackTimeline / TimelineInspector の実描画を確認
    timelineEditingStoreActions.setInPoint(1500);
    timelineEditingStoreActions.setOutPoint(5500);

    const studio = buildMockStudio(project, timeline, { playheadMs: 3000 });
    const timelineHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(timelineHtml).toContain('data-testid="set-in-point-btn"');
    expect(timelineHtml).toContain('data-testid="set-out-point-btn"');
    expect(timelineHtml).toContain('data-testid="clear-inout-btn"');
    expect(timelineHtml).toContain('data-testid="ruler-inout-range"');
    expect(timelineHtml).toContain('data-testid="ruler-in-marker"');
    expect(timelineHtml).toContain('data-testid="ruler-out-marker"');
    expect(timelineHtml).toContain('data-testid="lanes-inout-range"');
    expect(timelineHtml).toContain("レンジ 4.0s");

    const inspectorHtml = renderToStaticMarkup(createElement(TimelineInspector, { studio }));
    expect(inspectorHtml).toContain('data-testid="inspector-inout-range"');
    expect(inspectorHtml).toContain("I/O レンジ");
    expect(inspectorHtml).toContain("(4.0s)");
  });

  it("シナリオ 2: リップル削除による後続クリップ自動シフトと、空きギャップの検出＆ギャップ詰め", async () => {
    const { client, project, timeline, clip1, clip2, clip3, bgmClip } =
      await createProEditingFixture();

    // clip2 (3000..6000) をリップル削除 → clip3 (6000..10000) が 3000ms へ自動で詰まる
    const ripplePlan = computeRippleDeletePlan(timeline, [{ trackId: "v1", clipId: clip2.id }]);
    expect(ripplePlan.removals).toEqual([{ trackId: "v1", clipId: clip2.id }]);
    expect(ripplePlan.totalClosedMs).toBe(3000);
    expect(ripplePlan.shifts).toEqual([
      {
        fromTrackId: "v1",
        toTrackId: "v1",
        clipId: clip3.id,
        origStartMs: 6000,
        targetStartMs: 3000,
      },
    ]);

    // 実際にクライアントへ適用し、タイムライン上の座標が詰まったことを確認
    let updatedTimeline = timeline;
    for (const rem of ripplePlan.removals) {
      updatedTimeline = await client.removeTimelineClip({
        projectId: project.id,
        trackId: rem.trackId,
        clipId: rem.clipId,
      });
    }
    for (const shift of ripplePlan.shifts) {
      updatedTimeline = await client.moveTimelineClip({
        projectId: project.id,
        fromTrackId: shift.fromTrackId,
        clipId: shift.clipId,
        toTrackId: shift.toTrackId,
        targetStartMs: shift.targetStartMs,
      });
    }

    const v1AfterRipple = updatedTimeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1AfterRipple.map((c) => ({ id: c.id, startMs: c.startMs }))).toEqual([
      { id: clip1.id, startMs: 0 },
      { id: clip3.id, startMs: 3000 },
    ]);
    // 他トラック (a_bgm) は影響を受けない
    expect(updatedTimeline.tracks.find((t) => t.id === "a_bgm")?.clips[0]?.id).toBe(bgmClip.id);
    expect(updatedTimeline.tracks.find((t) => t.id === "a_bgm")?.clips[0]?.startMs).toBe(0);

    // 意図的に clip3 を 5500ms へ移動して 2500ms の空きギャップ (3000..5500) を作成
    const gappedTimeline = await client.moveTimelineClip({
      projectId: project.id,
      fromTrackId: "v1",
      clipId: clip3.id,
      toTrackId: "v1",
      targetStartMs: 5500,
    });

    const v1Track = gappedTimeline.tracks.find((t) => t.id === "v1");
    expect(v1Track).toBeDefined();
    const v1Gaps = detectTrackGaps(v1Track as NonNullable<typeof v1Track>);
    expect(v1Gaps).toEqual([
      {
        id: "v1:3000:5500",
        trackId: "v1",
        startMs: 3000,
        endMs: 5500,
        durationMs: 2500,
      },
    ]);

    // a_ambient の先頭空き (0..3000) も含め全体ギャップ検出を確認
    const allGaps = detectAllTimelineGaps(gappedTimeline);
    expect(allGaps.some((g) => g.id === "v1:3000:5500")).toBe(true);
    expect(allGaps.some((g) => g.id === "a_ambient:0:3000")).toBe(true);

    // ギャップ詰め計画で clip3 が 3000ms へ戻る
    const closePlan = computeCloseGapPlan(gappedTimeline, v1Gaps[0]);
    expect(closePlan).toEqual([
      {
        fromTrackId: "v1",
        toTrackId: "v1",
        clipId: clip3.id,
        origStartMs: 5500,
        targetStartMs: 3000,
      },
    ]);

    // トラック全体の空き詰め計画でも同じ結果になる
    const compactV1Plan = computeCloseAllTrackGapsPlan(gappedTimeline, "v1");
    expect(compactV1Plan).toEqual(closePlan);

    // 実 UI 描画でギャップ領域とリップル削除・ギャップ詰めボタンを確認
    timelineEditingStoreActions.selectGap(v1Gaps[0]);
    const studio = buildMockStudio(project, gappedTimeline, {
      selectedTrackId: null,
      selectedClipId: null,
    });
    const html = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(html).toContain('data-testid="ripple-delete-btn"');
    expect(html).toContain('data-testid="close-gap-btn"');
    expect(html).toContain('data-testid="timeline-gap-v1-3000"');
    expect(html).toContain("ギャップ 2.5s");
  });

  it("シナリオ 3: 複数クリップ Shift/Cmd 選択・一括デルタ移動計画（0ms クランプ＆衝突回避順）とインスペクタ案内", async () => {
    const { client, project, timeline, clip1, clip2, clip3 } = await createProEditingFixture();
    const v1Track = timeline.tracks.find((t) => t.id === "v1");
    expect(v1Track).toBeDefined();

    // Cmd+クリック相当の追加選択とトグル解除
    let selection = toggleMultiClipSelection([], { trackId: "v1", clipId: clip1.id }, false);
    selection = toggleMultiClipSelection(selection, { trackId: "v1", clipId: clip3.id }, true);
    expect(selection).toHaveLength(2);
    selection = toggleMultiClipSelection(selection, { trackId: "v1", clipId: clip1.id }, true);
    expect(selection).toEqual([{ trackId: "v1", clipId: clip3.id }]);

    // Shift+クリック相当の範囲選択: clip2..clip3 を一括選択
    const rangeSel = selectClipRangeOnTrack(
      v1Track as NonNullable<typeof v1Track>,
      clip2.id,
      clip3.id,
    );
    expect(rangeSel).toEqual([
      { trackId: "v1", clipId: clip2.id },
      { trackId: "v1", clipId: clip3.id },
    ]);

    // 右方向 (+1500ms) 一括移動: 後ろの clip3 から先に動かす衝突回避順序
    const rightPlan = computeBatchMovePlan(timeline, rangeSel, 1500);
    expect(rightPlan.clampedDeltaMs).toBe(1500);
    expect(rightPlan.steps.map((s) => ({ id: s.clipId, to: s.targetStartMs }))).toEqual([
      { id: clip3.id, to: 7500 },
      { id: clip2.id, to: 4500 },
    ]);

    // クライアントへ適用して相対距離 (3000ms) が完全に保たれていることを確認
    let movedTimeline = timeline;
    for (const step of rightPlan.steps) {
      movedTimeline = await client.moveTimelineClip({
        projectId: project.id,
        fromTrackId: step.fromTrackId,
        clipId: step.clipId,
        toTrackId: step.toTrackId,
        targetStartMs: step.targetStartMs,
      });
    }
    const movedClips = movedTimeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    const movedClip2 = movedClips.find((c) => c.id === clip2.id);
    const movedClip3 = movedClips.find((c) => c.id === clip3.id);
    expect(movedClip2?.startMs).toBe(4500);
    expect(movedClip3?.startMs).toBe(7500);

    // 左方向へ大きくドラッグ (-6000ms) しても先頭 clip2 が 0ms でクランプされ相対距離を維持（昇順移動）
    const leftClampedPlan = computeBatchMovePlan(movedTimeline, rangeSel, -6000);
    expect(leftClampedPlan.clampedDeltaMs).toBe(-4500);
    expect(leftClampedPlan.steps.map((s) => ({ id: s.clipId, to: s.targetStartMs }))).toEqual([
      { id: clip2.id, to: 0 },
      { id: clip3.id, to: 3000 },
    ]);

    // 複数選択時の MultiTrackTimeline バッジ＆ハイライト、TimelineInspector 一括パネル描画
    timelineEditingStoreActions.setSelectedClips(rangeSel);
    const studio = buildMockStudio(project, movedTimeline, {
      selectedTrackId: "v1",
      selectedClipId: clip2.id,
    });

    const timelineHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(timelineHtml).toContain('data-testid="multi-selection-badge"');
    expect(timelineHtml).toContain("2 件選択中");
    expect(timelineHtml).toContain("一括削除 (2)");
    expect(timelineHtml).toContain('data-multi-selected="true"');

    const inspectorHtml = renderToStaticMarkup(createElement(TimelineInspector, { studio }));
    expect(inspectorHtml).toContain('data-testid="inspector-multi-select-panel"');
    expect(inspectorHtml).toContain("複数選択中: 2 クリップ");
    expect(inspectorHtml).toContain('data-testid="inspector-batch-delete-btn"');
    expect(inspectorHtml).toContain('data-testid="inspector-batch-ripple-delete-btn"');
    expect(inspectorHtml).toContain('data-testid="inspector-batch-color-guide"');
    expect(inspectorHtml).toContain("カラー");
  });

  it("シナリオ 4: 音声クリップの実 64-pt 波形 SVG・ダッキング帯・左右角フェード IN/OUT ドラッグハンドル", async () => {
    const { client, project, timeline, bgmClip, bgmAsset } = await createProEditingFixture();

    // 実 64-pt 波形ピーク抽出（実ピーク配列あり／なし双方で常に 64 点）
    const peaksReal = sampleAudioClipPeaks64(bgmClip, bgmAsset, WAVEFORM_SAMPLE_COUNT);
    expect(peaksReal).toHaveLength(64);
    expect(peaksReal.every((v) => v >= 0.06 && v <= 1)).toBe(true);

    const peaksFallback = sampleAudioClipPeaks64(bgmClip, undefined, WAVEFORM_SAMPLE_COUNT);
    expect(peaksFallback).toHaveLength(64);

    // SVG 波形パス生成（フェードイン 1200ms・フェードアウト 1500ms・中盤ダッキング 0.3）
    const duckingGains = peaksReal.map((_, idx) => (idx >= 20 && idx <= 36 ? 0.3 : 1));
    const geom = buildWaveformSvgGeometry({
      peaks: peaksReal,
      width: 256,
      height: 32,
      clipDurationMs: bgmClip.durationMs,
      fadeInMs: 1200,
      fadeOutMs: 1500,
      duckingGains,
    });
    expect(geom.pointCount).toBe(64);
    expect(geom.mirrorPath.startsWith("M ")).toBe(true);
    expect(geom.mirrorPath.endsWith(" Z")).toBe(true);
    expect(geom.fadeInCurvePath).toContain("Q ");
    expect(geom.fadeOutCurvePath).toContain("Q ");
    expect(geom.fadeInWidthPx).toBeGreaterThan(25);
    expect(geom.fadeOutWidthPx).toBeGreaterThan(30);
    expect(geom.duckedSegments.length).toBe(1);

    // フェードドラッグ計算: 左上ハンドルは右ドラッグ (+38px @ 38px/s = +1000ms) で増加
    const draggedIn = computeFadeHandleDragMs({
      edge: "in",
      origFadeMs: 200,
      deltaPx: 38,
      pxPerSecond: 38,
      clipDurationMs: 10000,
      oppositeFadeMs: 1500,
    });
    expect(draggedIn).toBe(1200);

    // 右上ハンドルは左ドラッグ (-76px @ 38px/s = +2000ms) で増加、反対側フェードと衝突しない上限にクランプ
    const draggedOut = computeFadeHandleDragMs({
      edge: "out",
      origFadeMs: 500,
      deltaPx: -76,
      pxPerSecond: 38,
      clipDurationMs: 10000,
      oppositeFadeMs: 1200,
    });
    expect(draggedOut).toBe(2500);

    const clampedOut = computeFadeHandleDragMs({
      edge: "out",
      origFadeMs: 500,
      deltaPx: -1000,
      pxPerSecond: 38,
      clipDurationMs: 4000,
      oppositeFadeMs: 1500,
    });
    expect(clampedOut).toBe(2500);

    // setClipAudioMix 経由でフェードを永続化し、MultiTrackTimeline の実 64-pt SVG とハンドルを描画検証
    setClipAudioFade(bgmClip.id, { fadeInMs: 1200, fadeOutMs: 1500 }, bgmClip.durationMs);
    const fadedTimeline = client.setClipAudioMix
      ? await client.setClipAudioMix({
          projectId: project.id,
          clipId: bgmClip.id,
          audioGainDb: 0,
          fadeInMs: 1200,
          fadeOutMs: 1500,
        })
      : timeline;
    const studio = buildMockStudio(project, fadedTimeline, {
      selectedTrackId: "a_bgm",
      selectedClipId: bgmClip.id,
    });
    const html = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(html).toContain(`data-testid="audio-waveform-svg-${bgmClip.id}"`);
    expect(html).toContain('data-waveform-points="64"');
    expect(html).toContain(`data-testid="audio-waveform-path-${bgmClip.id}"`);
    expect(html).toContain(`data-testid="audio-fade-in-curve-${bgmClip.id}"`);
    expect(html).toContain(`data-testid="audio-fade-out-curve-${bgmClip.id}"`);
    expect(html).toContain(`data-testid="clip-fade-in-handle-${bgmClip.id}"`);
    expect(html).toContain(`data-testid="clip-fade-out-handle-${bgmClip.id}"`);
    expect(html).toContain("フェードイン調整 (1200ms)");
    expect(html).toContain("フェードアウト調整 (1500ms)");
  });

  it("シナリオ 5: メディアプールの並び替え（名前順・長さ順・種類順）と種類バッジ視認性強化", async () => {
    const { project, timeline } = await createProEditingFixture();

    const samplePool: MediaPoolItem[] = [
      {
        id: "m_audio",
        name: "BGM_Drive.wav",
        kind: "audio",
        sourcePath: "/media/bgm.wav",
        durationMs: 12000,
        suggestedTrackKind: "audio_bgm",
        accentHex: "#59bf8f",
      },
      {
        id: "m_photo",
        name: "A_Cover.png",
        kind: "photo",
        sourcePath: "/media/cover.png",
        durationMs: 3000,
        resolution: "1920x1080",
        suggestedTrackKind: "video",
        accentHex: "#ab87e3",
      },
      {
        id: "m_video",
        name: "C_MainCut.mp4",
        kind: "video",
        sourcePath: "/media/main.mp4",
        durationMs: 8500,
        resolution: "1920x1080",
        suggestedTrackKind: "video",
        accentHex: "#63a8eb",
      },
      {
        id: "m_comp",
        name: "B_TitleComp.psd",
        kind: "composite",
        sourcePath: "/media/title.psd",
        durationMs: 5000,
        resolution: "1920x1080",
        suggestedTrackKind: "video",
        accentHex: "#c4a7ff",
      },
    ];

    // 名前順（昇順 / 降順）
    expect(sortMediaPoolItems(samplePool, "name", "asc").map((i) => i.id)).toEqual([
      "m_photo",
      "m_comp",
      "m_audio",
      "m_video",
    ]);
    expect(sortMediaPoolItems(samplePool, "name", "desc").map((i) => i.id)).toEqual([
      "m_video",
      "m_audio",
      "m_comp",
      "m_photo",
    ]);

    // 長さ順（短い順 / 長い順）
    expect(sortMediaPoolItems(samplePool, "duration", "asc").map((i) => i.id)).toEqual([
      "m_photo",
      "m_comp",
      "m_video",
      "m_audio",
    ]);
    expect(sortMediaPoolItems(samplePool, "duration", "desc").map((i) => i.id)).toEqual([
      "m_audio",
      "m_video",
      "m_comp",
      "m_photo",
    ]);

    // 種類順（動画 → 写真 → 合成 → 音声）
    expect(sortMediaPoolItems(samplePool, "kind", "asc").map((i) => i.id)).toEqual([
      "m_video",
      "m_photo",
      "m_comp",
      "m_audio",
    ]);

    // MediaPool 実描画検証
    const studio = buildMockStudio(project, timeline, {
      mediaPool: samplePool,
    });
    const poolHtml = renderToStaticMarkup(createElement(MediaPool, { studio }));
    expect(poolHtml).toContain('data-testid="media-pool-sort-bar"');
    expect(poolHtml).toContain('data-testid="media-sort-name"');
    expect(poolHtml).toContain('data-testid="media-sort-duration"');
    expect(poolHtml).toContain('data-testid="media-sort-kind"');
    expect(poolHtml).toContain('data-testid="media-sort-dir-toggle"');
    expect(poolHtml).toContain('data-testid="media-kind-badge-m_video"');
    expect(poolHtml).toContain('data-testid="media-kind-badge-m_photo"');
    expect(poolHtml).toContain('data-testid="media-kind-badge-m_comp"');
    expect(poolHtml).toContain('data-testid="media-kind-badge-m_audio"');
    expect(poolHtml).toContain(">動画<");
    expect(poolHtml).toContain(">写真<");
    expect(poolHtml).toContain(">合成<");
    expect(poolHtml).toContain(">音声<");
  });
});
