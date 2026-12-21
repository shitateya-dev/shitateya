import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  applyProTrimPlanWithDispatcher,
  MultiTrackTimeline,
} from "../features/timeline/MultiTrackTimeline";
import { resetProEditsState } from "../features/timeline/proEditsStore";
import {
  applyProTrimPlanToTrack,
  computeRippleTrimPlan,
  computeRollEditPlan,
  computeSlideEditPlan,
  computeSlipEditPlan,
  findAdjacentRollPair,
  formatTrimDeltaHud,
  framesToMs,
  msToFrames,
} from "../features/timeline/proTrimEngine";
import {
  detectTrackGaps,
  timelineEditingStoreActions,
} from "../features/timeline/timelineEditingMath";
import { timelineMarkersStoreActions } from "../features/timeline/timelineMarkersStore";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../generated/bindings";

function makeClip(
  id: string,
  name: string,
  startMs: number,
  durationMs: number,
  sourceInMs = 0,
): TimelineClipDto_Serialize {
  return {
    id,
    name,
    sourcePath: `/media/${id}.mp4`,
    startMs,
    durationMs,
    sourceInMs,
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    adjustment: { ...ZERO_CLIP_ADJUSTMENT },
    transitionIn: null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    muted: false,
  };
}

function makeVideoTrack(clips: TimelineClipDto_Serialize[]): TimelineTrackDto_Serialize {
  return {
    id: "v1",
    name: "Video 1",
    kind: "video",
    muted: false,
    solo: false,
    visible: true,
    volumeDb: 0,
    clips,
    subtitleCues: [],
  };
}

function requireVideoTrack(
  timeline: TimelineSnapshotDto_Serialize,
  trackId = "v1",
): TimelineTrackDto_Serialize {
  const track = timeline.tracks.find((t) => t.id === trackId);
  if (!track) {
    throw new Error(`Track ${trackId} not found`);
  }
  return track;
}

function assertZeroOverlaps(clips: readonly TimelineClipDto_Serialize[]): void {
  const sorted = clips.slice().sort((a, b) => a.startMs - b.startMs);
  for (let i = 1; i < sorted.length; i += 1) {
    const prevEnd = sorted[i - 1].startMs + sorted[i - 1].durationMs;
    expect(sorted[i].startMs).toBeGreaterThanOrEqual(prevEnd);
  }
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

async function createThreeClipTimelineFixture() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Pro Trim Modes 249",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const added = await client.addMediaAssets({
    projectId: project.id,
    paths: ["/media/cut_a.mp4", "/media/cut_b.mp4", "/media/cut_c.mp4"],
  });

  await client.addTimelineClip({
    projectId: project.id,
    trackId: "v1",
    clip: makeClip("clip_a", "カットA", 0, 3000, 0),
    placementMode: "exact",
  });
  await client.addTimelineClip({
    projectId: project.id,
    trackId: "v1",
    clip: makeClip("clip_b", "カットB", 3000, 3000, 1000),
    placementMode: "exact",
  });
  const timeline = await client.addTimelineClip({
    projectId: project.id,
    trackId: "v1",
    clip: makeClip("clip_c", "カットC", 6000, 3000, 1500),
    placementMode: "exact",
  });

  return { client, project: added.project, timeline };
}

describe("Issue #249: DaVinci Resolve Pro Trim Edit Modes（ロール・スリップ・スライド・リップルトリム＆デルタ HUD）利用者シナリオ", () => {
  afterEach(() => {
    resetProEditsState();
    timelineEditingStoreActions.resetTimelineEditingSession();
    timelineMarkersStoreActions.reset({ clearStorage: true });
  });

  it("シナリオ 1 (ロール編集): 隣接クリップ A(0..3000ms) と B(3000..6000ms, in=1000ms) のカット点を +500ms 移動すると総尺 6000ms を厳密維持し、最小尺と in>=0 で安全にクランプされる", async () => {
    const track = makeVideoTrack([
      makeClip("clip_a", "カットA", 0, 3000, 0),
      makeClip("clip_b", "カットB", 3000, 3000, 1000),
    ]);

    // 隣接カット検出
    const pairFromA = findAdjacentRollPair(track, "clip_a", "end");
    expect(pairFromA).toEqual({
      leftClipId: "clip_a",
      rightClipId: "clip_b",
      cutPointMs: 3000,
    });

    // +500ms のロール編集計画
    const plan = computeRollEditPlan(track, "clip_a", "clip_b", 500, 200, { fps: 30 });
    expect(plan.mode).toBe("roll");
    expect(plan.appliedDeltaMs).toBe(500);
    expect(plan.deltaFrames).toBe(15);
    expect(plan.clamped).toBe(false);
    expect(plan.hudLabel).toBe("ロール編集: +15f (+0.50秒)");
    expect(formatTrimDeltaHud("roll", 500, 30)).toBe("ロール編集: +15f (+0.50秒)");

    // 衝突回避のため、右へ動かすときは clip_b を先に詰めてから clip_a を伸ばす順序になっている
    expect(plan.steps.map((step) => step.clipId)).toEqual(["clip_b", "clip_a"]);

    const updatedTrack = applyProTrimPlanToTrack(track, plan);
    const clipA = updatedTrack.clips.find((c) => c.id === "clip_a");
    const clipB = updatedTrack.clips.find((c) => c.id === "clip_b");
    expect(clipA?.startMs).toBe(0);
    expect(clipA?.durationMs).toBe(3500);
    expect(clipA?.sourceInMs).toBe(0);
    expect(clipB?.startMs).toBe(3500);
    expect(clipB?.durationMs).toBe(2500);
    expect(clipB?.sourceInMs).toBe(1500);
    expect((clipA?.durationMs ?? 0) + (clipB?.durationMs ?? 0)).toBe(6000);
    expect(detectTrackGaps(updatedTrack)).toHaveLength(0);
    assertZeroOverlaps(updatedTrack.clips);

    // クランプ検証 1: 右方向へ極端に動かしても B の尺が minDurationMs (200ms) 未満にならない
    const clampRight = computeRollEditPlan(track, "clip_a", "clip_b", 5000, 200, { fps: 30 });
    expect(clampRight.clamped).toBe(true);
    expect(clampRight.appliedDeltaMs).toBe(2800);
    const rightTrack = applyProTrimPlanToTrack(track, clampRight);
    expect(rightTrack.clips[0].durationMs).toBe(5800);
    expect(rightTrack.clips[1].startMs).toBe(5800);
    expect(rightTrack.clips[1].durationMs).toBe(200);
    expect(rightTrack.clips[0].durationMs + rightTrack.clips[1].durationMs).toBe(6000);

    // クランプ検証 2: 左方向へ極端に動かしても B の sourceInMs が 0 未満にならない
    const clampLeftSourceIn = computeRollEditPlan(track, "clip_a", "clip_b", -5000, 200, {
      fps: 30,
    });
    expect(clampLeftSourceIn.clamped).toBe(true);
    expect(clampLeftSourceIn.appliedDeltaMs).toBe(-1000);
    const leftTrack = applyProTrimPlanToTrack(track, clampLeftSourceIn);
    expect(leftTrack.clips[0].durationMs).toBe(2000);
    expect(leftTrack.clips[1].startMs).toBe(2000);
    expect(leftTrack.clips[1].durationMs).toBe(4000);
    expect(leftTrack.clips[1].sourceInMs).toBe(0);

    // クランプ検証 3: B の素材余裕が十分でも A の尺が minDurationMs 未満にならない
    const ampleSourceTrack = makeVideoTrack([
      makeClip("clip_a", "カットA", 0, 3000, 0),
      makeClip("clip_b", "カットB", 3000, 3000, 5000),
    ]);
    const clampLeftMinDur = computeRollEditPlan(ampleSourceTrack, "clip_a", "clip_b", -4000, 200, {
      fps: 30,
    });
    expect(clampLeftMinDur.clamped).toBe(true);
    expect(clampLeftMinDur.appliedDeltaMs).toBe(-2800);
    const leftMinTrack = applyProTrimPlanToTrack(ampleSourceTrack, clampLeftMinDur);
    expect(leftMinTrack.clips[0].durationMs).toBe(200);
    expect(leftMinTrack.clips[1].startMs).toBe(200);
    expect(leftMinTrack.clips[1].durationMs).toBe(5800);
    expect(leftMinTrack.clips[1].sourceInMs).toBe(2200);

    // 実クライアント (browserStudioClient.trimTimelineClip) へ順次適用しても重なり・ズレが起きない
    const { client, project, timeline } = await createThreeClipTimelineFixture();
    const liveTrack = requireVideoTrack(timeline);
    const livePlan = computeRollEditPlan(liveTrack, "clip_a", "clip_b", 500, 200, { fps: 30 });
    let latestTimeline = timeline;
    await applyProTrimPlanWithDispatcher(livePlan, async (trackId, clipId, patch) => {
      latestTimeline = await client.trimTimelineClip({
        projectId: project.id,
        trackId,
        clipId,
        startMs: patch.startMs ?? null,
        durationMs: patch.durationMs ?? null,
        sourceInMs: patch.sourceInMs ?? null,
      });
    });
    const finalV1 = requireVideoTrack(latestTimeline);
    expect(finalV1.clips[0]).toMatchObject({ id: "clip_a", startMs: 0, durationMs: 3500 });
    expect(finalV1.clips[1]).toMatchObject({
      id: "clip_b",
      startMs: 3500,
      durationMs: 2500,
      sourceInMs: 1500,
    });
    expect(finalV1.clips[2]).toMatchObject({ id: "clip_c", startMs: 6000, durationMs: 3000 });
    expect(latestTimeline.totalDurationMs).toBe(9000);
  });

  it("シナリオ 2 (スリップ＆スライド編集): スリップは位置・尺を完全固定して素材開始位置のみ動かし、スライドは中間クリップ移動に合わせて前後クリップを隙間・重なりゼロ＆総尺不変で自動調整する", async () => {
    // 1. スリップ編集: B(start=3000, duration=3000, sourceIn=1000) を +400ms スリップ
    const clipB = makeClip("clip_b", "カットB", 3000, 3000, 1000);
    const slipPlan = computeSlipEditPlan(clipB, 400, 6000, { trackId: "v1", fps: 30 });
    expect(slipPlan.mode).toBe("slip");
    expect(slipPlan.appliedDeltaMs).toBe(400);
    expect(slipPlan.deltaFrames).toBe(12);
    expect(slipPlan.hudLabel).toBe("スリップ編集: +12f (+0.40秒)");
    expect(slipPlan.steps).toHaveLength(1);
    expect(slipPlan.steps[0]).toMatchObject({
      clipId: "clip_b",
      startMs: 3000,
      durationMs: 3000,
      sourceInMs: 1400,
    });

    // スリップの上下限クランプ ([0, sourceDurationMs - durationMs])
    const slipClampHigh = computeSlipEditPlan(clipB, 5000, 6000, { trackId: "v1", fps: 30 });
    expect(slipClampHigh.clamped).toBe(true);
    expect(slipClampHigh.appliedDeltaMs).toBe(2000);
    expect(slipClampHigh.steps[0].sourceInMs).toBe(3000);
    expect(slipClampHigh.steps[0].startMs).toBe(3000);
    expect(slipClampHigh.steps[0].durationMs).toBe(3000);

    const slipClampLow = computeSlipEditPlan(clipB, -5000, 6000, { trackId: "v1", fps: 30 });
    expect(slipClampLow.clamped).toBe(true);
    expect(slipClampLow.appliedDeltaMs).toBe(-1000);
    expect(slipClampLow.steps[0].sourceInMs).toBe(0);

    // 2. スライド編集: A(0..3000) - B(3000..6000) - C(6000..9000, in=1500) の中間 B を +500ms スライド
    const { client, project, timeline } = await createThreeClipTimelineFixture();
    const v1Track = requireVideoTrack(timeline);
    const slideRightPlan = computeSlideEditPlan(v1Track, "clip_b", 500, 200, { fps: 30 });
    expect(slideRightPlan.mode).toBe("slide");
    expect(slideRightPlan.appliedDeltaMs).toBe(500);
    expect(slideRightPlan.deltaFrames).toBe(15);
    expect(slideRightPlan.hudLabel).toBe("スライド編集: +15f (+0.50秒)");
    // 右スライドの衝突回避順: C を先に縮める -> B を移動 -> A を伸ばす
    expect(slideRightPlan.steps.map((s) => s.clipId)).toEqual(["clip_c", "clip_b", "clip_a"]);

    let latestTimeline = timeline;
    await applyProTrimPlanWithDispatcher(slideRightPlan, async (trackId, clipId, patch) => {
      latestTimeline = await client.trimTimelineClip({
        projectId: project.id,
        trackId,
        clipId,
        startMs: patch.startMs ?? null,
        durationMs: patch.durationMs ?? null,
        sourceInMs: patch.sourceInMs ?? null,
      });
    });

    const afterSlideRight = requireVideoTrack(latestTimeline);
    expect(afterSlideRight.clips[0]).toMatchObject({
      id: "clip_a",
      startMs: 0,
      durationMs: 3500,
      sourceInMs: 0,
    });
    expect(afterSlideRight.clips[1]).toMatchObject({
      id: "clip_b",
      startMs: 3500,
      durationMs: 3000,
      sourceInMs: 1000,
    });
    expect(afterSlideRight.clips[2]).toMatchObject({
      id: "clip_c",
      startMs: 6500,
      durationMs: 2500,
      sourceInMs: 2000,
    });
    expect(detectTrackGaps(afterSlideRight)).toHaveLength(0);
    assertZeroOverlaps(afterSlideRight.clips);
    expect(latestTimeline.totalDurationMs).toBe(9000);

    // 左スライド (-500ms) で完全に元の状態へ戻せる（衝突回避順: A -> B -> C）
    const slideLeftPlan = computeSlideEditPlan(afterSlideRight, "clip_b", -500, 200, { fps: 30 });
    expect(slideLeftPlan.steps.map((s) => s.clipId)).toEqual(["clip_a", "clip_b", "clip_c"]);
    await applyProTrimPlanWithDispatcher(slideLeftPlan, async (trackId, clipId, patch) => {
      latestTimeline = await client.trimTimelineClip({
        projectId: project.id,
        trackId,
        clipId,
        startMs: patch.startMs ?? null,
        durationMs: patch.durationMs ?? null,
        sourceInMs: patch.sourceInMs ?? null,
      });
    });
    const afterSlideBack = requireVideoTrack(latestTimeline);
    expect(afterSlideBack.clips[0]).toMatchObject({ startMs: 0, durationMs: 3000 });
    expect(afterSlideBack.clips[1]).toMatchObject({ startMs: 3000, durationMs: 3000 });
    expect(afterSlideBack.clips[2]).toMatchObject({
      startMs: 6000,
      durationMs: 3000,
      sourceInMs: 1500,
    });
    expect(latestTimeline.totalDurationMs).toBe(9000);
  });

  it("シナリオ 3 (リップルトリム＆MultiTrackTimeline UI): クリップ A の右端を -500ms リップルトリムすると後続 B・C が自動で -500ms 詰まり、タイムライン UI に日本語モード切替とライブ HUD が横見切れなく表示される", async () => {
    const { client, project, timeline } = await createThreeClipTimelineFixture();
    const v1Track = requireVideoTrack(timeline);

    // 1. A の右端を -500ms リップルトリム -> B・C が -500ms 自動シフト
    const rippleShrinkPlan = computeRippleTrimPlan(v1Track, "clip_a", "end", -500, 200, {
      fps: 30,
    });
    expect(rippleShrinkPlan.mode).toBe("ripple");
    expect(rippleShrinkPlan.appliedDeltaMs).toBe(-500);
    expect(rippleShrinkPlan.deltaFrames).toBe(-15);
    expect(rippleShrinkPlan.hudLabel).toBe("リップルトリム: -15f (-0.50秒)");
    expect(rippleShrinkPlan.steps.map((s) => s.clipId)).toEqual(["clip_a", "clip_b", "clip_c"]);

    let latestTimeline = timeline;
    await applyProTrimPlanWithDispatcher(rippleShrinkPlan, async (trackId, clipId, patch) => {
      latestTimeline = await client.trimTimelineClip({
        projectId: project.id,
        trackId,
        clipId,
        startMs: patch.startMs ?? null,
        durationMs: patch.durationMs ?? null,
        sourceInMs: patch.sourceInMs ?? null,
      });
    });

    const afterShrink = requireVideoTrack(latestTimeline);
    expect(afterShrink.clips[0]).toMatchObject({ id: "clip_a", startMs: 0, durationMs: 2500 });
    expect(afterShrink.clips[1]).toMatchObject({ id: "clip_b", startMs: 2500, durationMs: 3000 });
    expect(afterShrink.clips[2]).toMatchObject({ id: "clip_c", startMs: 5500, durationMs: 3000 });
    expect(detectTrackGaps(afterShrink)).toHaveLength(0);
    assertZeroOverlaps(afterShrink.clips);
    expect(latestTimeline.totalDurationMs).toBe(8500);

    // 2. A の右端を +500ms リップル延長 -> 右端クリップから順に押し出して 9000ms に復元
    const rippleGrowPlan = computeRippleTrimPlan(afterShrink, "clip_a", "end", 500, 200, {
      fps: 30,
    });
    expect(rippleGrowPlan.steps.map((s) => s.clipId)).toEqual(["clip_c", "clip_b", "clip_a"]);
    await applyProTrimPlanWithDispatcher(rippleGrowPlan, async (trackId, clipId, patch) => {
      latestTimeline = await client.trimTimelineClip({
        projectId: project.id,
        trackId,
        clipId,
        startMs: patch.startMs ?? null,
        durationMs: patch.durationMs ?? null,
        sourceInMs: patch.sourceInMs ?? null,
      });
    });
    const afterGrow = requireVideoTrack(latestTimeline);
    expect(afterGrow.clips[0]).toMatchObject({ startMs: 0, durationMs: 3000 });
    expect(afterGrow.clips[1]).toMatchObject({ startMs: 3000, durationMs: 3000 });
    expect(afterGrow.clips[2]).toMatchObject({ startMs: 6000, durationMs: 3000 });
    expect(latestTimeline.totalDurationMs).toBe(9000);

    // 3. B の左端 (start) を +500ms リップルトリム -> B は開始位置を維持しつつ尺 -500ms・sourceIn +500ms、後続 C も -500ms シフト
    const rippleStartPlan = computeRippleTrimPlan(afterGrow, "clip_b", "start", 500, 200, {
      fps: 30,
    });
    const afterRippleStart = applyProTrimPlanToTrack(afterGrow, rippleStartPlan);
    expect(afterRippleStart.clips[1]).toMatchObject({
      id: "clip_b",
      startMs: 3000,
      durationMs: 2500,
      sourceInMs: 1500,
    });
    expect(afterRippleStart.clips[2]).toMatchObject({
      id: "clip_c",
      startMs: 5500,
      durationMs: 3000,
    });
    expect(detectTrackGaps(afterRippleStart)).toHaveLength(0);

    // フレーム <-> ms 変換ユーティリティ精度
    expect(msToFrames(500, 30)).toBe(15);
    expect(framesToMs(15, 30)).toBe(500);

    // 4. MultiTrackTimeline UI (1280×720 ノートPC幅): 非見切れツールバー内に日本語トリムモード切替＆ライブデルタ HUD・微調整ボタンが描画される
    const laptopStudio = buildMockStudio(project, latestTimeline, {
      density: "laptop",
      viewportWidth: 1280,
      selectedTrackId: "v1",
      selectedClipId: "clip_a",
    });

    const htmlRollActive = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: laptopStudio,
        initialTrimMode: "roll",
        initialTrimPreviewDeltaMs: 500,
      }),
    );

    // ツールバーが PR #200 の flex-wrap 非見切れ構成を維持している
    const toolbarActionsTag =
      htmlRollActive.match(/<div[^>]*data-testid="timeline-toolbar-actions"[^>]*>/)?.[0] ?? "";
    expect(toolbarActionsTag).toContain("flex-wrap");
    expect(toolbarActionsTag).not.toContain("overflow-x-auto");

    // 5つの日本語トリムモード切替ボタンが揃っている
    expect(htmlRollActive).toContain('data-testid="trim-mode-selector"');
    expect(htmlRollActive).toContain('data-testid="trim-mode-select"');
    expect(htmlRollActive).toContain('data-testid="trim-mode-roll"');
    expect(htmlRollActive).toContain('data-testid="trim-mode-slip"');
    expect(htmlRollActive).toContain('data-testid="trim-mode-slide"');
    expect(htmlRollActive).toContain('data-testid="trim-mode-ripple"');
    expect(htmlRollActive).toContain(">選択<");
    expect(htmlRollActive).toContain(">ロール<");
    expect(htmlRollActive).toContain(">スリップ<");
    expect(htmlRollActive).toContain(">スライド<");
    expect(htmlRollActive).toContain(">リップル<");

    // ロール編集モード時は Pro Trim 操作ストリップ・ライブデルタ HUD・フレーム単位微調整ボタンを表示する
    expect(htmlRollActive).toContain('data-testid="pro-trim-control-strip"');
    expect(htmlRollActive).toContain('data-testid="trim-delta-hud"');
    expect(htmlRollActive).toContain("ロール編集: +15f (+0.50秒)");
    expect(htmlRollActive).toContain('data-testid="trim-nudge-minus-10f"');
    expect(htmlRollActive).toContain('data-testid="trim-nudge-minus-1f"');
    expect(htmlRollActive).toContain('data-testid="trim-nudge-plus-1f"');
    expect(htmlRollActive).toContain('data-testid="trim-nudge-plus-10f"');
  });
});
