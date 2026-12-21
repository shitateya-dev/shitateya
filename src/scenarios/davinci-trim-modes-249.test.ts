import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  recoveryStoreActions,
  resetRecoveryStore,
  STUDIO_SHORTCUT_GROUPS,
} from "../features/recovery/recoveryStore";
import { StudioOverlays } from "../features/recovery/StudioOverlays";
import {
  applyProTrimPlanWithDispatcher,
  handleMultiTrackTimelineKeyDown,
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
    resetRecoveryStore(null);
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
    expect(htmlRollActive).toContain(">リップルトリム<");
    expect(htmlRollActive).toContain(">詰めて削除<");

    // ロール編集モード時は Pro Trim 操作ストリップ・ライブデルタ HUD・フレーム単位微調整ボタンを表示する
    expect(htmlRollActive).toContain('data-testid="pro-trim-control-strip"');
    expect(htmlRollActive).toContain('data-testid="trim-delta-hud"');
    expect(htmlRollActive).toContain("ロール編集: +15f (+0.50秒)");
    expect(htmlRollActive).toContain('data-testid="trim-nudge-minus-10f"');
    expect(htmlRollActive).toContain('data-testid="trim-nudge-minus-1f"');
    expect(htmlRollActive).toContain('data-testid="trim-nudge-plus-1f"');
    expect(htmlRollActive).toContain('data-testid="trim-nudge-plus-10f"');
  });

  it("シナリオ 4 (Issue #259 UX 修正): 1280×720・1920×1080 で同名ボタン重複ゼロ・1段収まりを維持し、モーダル表示中のトリム誤作動を完全遮断してショートカット一覧へ R/Y/U/T を明記する", async () => {
    const { project, timeline } = await createThreeClipTimelineFixture();

    const extractToolbarMarkup = (html: string): string => {
      const start = html.indexOf('data-testid="timeline-toolbar"');
      const end = html.indexOf('data-testid="toggle-audio-mixer"');
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      const closingButtonIdx = html.indexOf("</button>", end);
      return html.slice(start, closingButtonIdx + "</button>".length);
    };

    const collectVisibleButtonLabels = (markup: string): string[] => {
      const labels: string[] = [];
      for (const match of markup.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) {
        const text = match[1].replace(/<[^>]+>/g, "").trim();
        if (text.length > 0) {
          labels.push(text);
        }
      }
      return labels;
    };

    // 1. 1280×720 (laptop) および 1920×1080 (desktop) でツールバー内の同名ボタン重複ゼロ＆初期アイドル時は Pro Trim 帯非表示
    for (const [density, viewportWidth] of [
      ["laptop", 1280],
      ["desktop", 1920],
    ] as const) {
      const studio = buildMockStudio(project, timeline, {
        density,
        viewportWidth,
        timelineTool: "select",
        selectedTrackId: "v1",
        selectedClipId: "clip_a",
      });
      const idleHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));

      const toolbarTag = idleHtml.match(/<div[^>]*data-testid="timeline-toolbar"[^>]*>/)?.[0] ?? "";
      expect(toolbarTag).toContain("xl:h-[28px]");
      expect(toolbarTag).toContain("xl:flex-nowrap");

      const toolbarMarkup = extractToolbarMarkup(idleHtml);
      const visibleLabels = collectVisibleButtonLabels(toolbarMarkup);
      const labelCounts = new Map<string, number>();
      for (const label of visibleLabels) {
        labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
      }
      const duplicateLabels = [...labelCounts.entries()].filter(([, count]) => count > 1);
      expect(duplicateLabels).toEqual([]);

      // 「選択」は 1 つのみ、「リップルトリム」と「詰めて削除」で明確に分離されている
      expect(labelCounts.get("選択")).toBe(1);
      expect(labelCounts.get("リップル")).toBeUndefined();
      expect(labelCounts.get("リップルトリム")).toBe(1);
      expect(labelCounts.get("詰めて削除")).toBe(1);

      // ツールバー内で aria-pressed="true" な「選択」系ボタンは trim-mode-select のみ（二重アクティブなし）
      const pressedSelectButtons = toolbarMarkup.match(
        /<button\b[^>]*aria-pressed="true"[^>]*>[\s\S]*?選択[\s\S]*?<\/button>/g,
      );
      expect(pressedSelectButtons).toHaveLength(1);

      // 通常選択（アイドル）時は Pro Trim 操作ストリップを表示せず縦幅を圧迫しない
      expect(idleHtml).not.toContain('data-testid="pro-trim-control-strip"');
    }

    // 2. モーダル表示中および入力欄フォーカス中は R/Y/U/T/V・M/I/O・Alt+X・Shift+Delete が裏側へ突き抜けない
    const baseStudio = buildMockStudio(project, timeline, {
      workspace: "timeline",
      activeStudioMode: "timeline",
      exportModalOpen: false,
    });
    const makeKeyEvent = (overrides: {
      key: string;
      code?: string;
      altKey?: boolean;
      shiftKey?: boolean;
      target?: EventTarget | null;
    }) => ({
      key: overrides.key,
      code: overrides.code ?? `Key${overrides.key.toUpperCase()}`,
      metaKey: false,
      ctrlKey: false,
      shiftKey: overrides.shiftKey ?? false,
      altKey: overrides.altKey ?? false,
      defaultPrevented: false,
      target: overrides.target ?? null,
      preventDefault: vi.fn(),
    });

    const selectTrimMode = vi.fn();
    const quickAddMarker = vi.fn();
    const setInPoint = vi.fn();
    const setOutPoint = vi.fn();
    const clearInOutRange = vi.fn();
    const rippleDelete = vi.fn();
    const handlers = {
      playheadMs: 3000,
      rippleDelete,
      quickAddMarker,
      selectTrimMode,
      setInPoint,
      setOutPoint,
      clearInOutRange,
    };

    const blockedEvents = [
      makeKeyEvent({ key: "t" }),
      makeKeyEvent({ key: "y" }),
      makeKeyEvent({ key: "u" }),
      makeKeyEvent({ key: "r" }),
      makeKeyEvent({ key: "v" }),
      makeKeyEvent({ key: "m" }),
      makeKeyEvent({ key: "i" }),
      makeKeyEvent({ key: "o" }),
      makeKeyEvent({ key: "x", code: "KeyX", altKey: true }),
      makeKeyEvent({ key: "Delete", code: "Delete", shiftKey: true }),
    ];

    // 2a. 書き出しモーダル表示中 (exportModalOpen: true)
    const exportOpenStudio = { ...baseStudio, exportModalOpen: true };
    for (const ev of blockedEvents) {
      expect(handleMultiTrackTimelineKeyDown(ev, exportOpenStudio, handlers)).toBe(false);
    }

    // 2b. ショートカット一覧モーダル表示中 (shortcutsModalOpen: true)
    recoveryStoreActions.setShortcutsModalOpen(true);
    for (const ev of blockedEvents) {
      expect(handleMultiTrackTimelineKeyDown(ev, baseStudio, handlers)).toBe(false);
    }
    recoveryStoreActions.setShortcutsModalOpen(false);

    // 2c. 未保存変更確認ダイアログ表示中 (pendingGuard active)
    recoveryStoreActions.requestUnsavedGuard({
      kind: "open_project",
      title: "未保存の変更があります",
      description: "保存しますか？",
      confirmDiscardLabel: "破棄して開く",
      onSaveAndContinue: () => {},
      onDiscardAndContinue: () => {},
    });
    for (const ev of blockedEvents) {
      expect(handleMultiTrackTimelineKeyDown(ev, baseStudio, handlers)).toBe(false);
    }
    recoveryStoreActions.cancelUnsavedGuard();

    // 2d. プロジェクト設定モーダル表示中 (modalOpen: true)
    for (const ev of blockedEvents) {
      expect(handleMultiTrackTimelineKeyDown(ev, baseStudio, handlers, { modalOpen: true })).toBe(
        false,
      );
    }

    // 2e. テキスト入力欄 (<input> / <textarea> / <select>) フォーカス中
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      const target = { tagName, isContentEditable: false } as unknown as EventTarget;
      expect(
        handleMultiTrackTimelineKeyDown(makeKeyEvent({ key: "t", target }), baseStudio, handlers),
      ).toBe(false);
    }

    expect(selectTrimMode).not.toHaveBeenCalled();
    expect(quickAddMarker).not.toHaveBeenCalled();
    expect(setInPoint).not.toHaveBeenCalled();
    expect(setOutPoint).not.toHaveBeenCalled();
    expect(clearInOutRange).not.toHaveBeenCalled();
    expect(rippleDelete).not.toHaveBeenCalled();

    // 2f. モーダルを閉じた通常状態では R / Y / U / T / V が正しくトリムモードを切り替える
    for (const [key, expectedMode] of [
      ["r", "roll"],
      ["y", "slip"],
      ["u", "slide"],
      ["t", "ripple"],
      ["v", "select"],
    ] as const) {
      const ev = makeKeyEvent({ key });
      expect(handleMultiTrackTimelineKeyDown(ev, baseStudio, handlers)).toBe(true);
      expect(selectTrimMode).toHaveBeenLastCalledWith(expectedMode);
    }

    // 3. STUDIO_SHORTCUT_GROUPS の Timeline 分類に R / Y / U / T が競合なく掲載され、? モーダルにも描画される
    const generalEntries = STUDIO_SHORTCUT_GROUPS.find((g) => g.id === "general")?.entries ?? [];
    const timelineEntries = STUDIO_SHORTCUT_GROUPS.find((g) => g.id === "timeline")?.entries ?? [];
    const generalKeySet = new Set(generalEntries.map((e) => e.keys.join("+")));
    const timelineSeen = new Set<string>();
    for (const entry of timelineEntries) {
      const combo = entry.keys.join("+");
      expect(timelineSeen.has(combo)).toBe(false);
      expect(generalKeySet.has(combo)).toBe(false);
      timelineSeen.add(combo);
    }

    expect(
      timelineEntries.some((e) => e.keys.join("+") === "R" && e.description.includes("ロール編集")),
    ).toBe(true);
    expect(
      timelineEntries.some(
        (e) => e.keys.join("+") === "Y" && e.description.includes("スリップ編集"),
      ),
    ).toBe(true);
    expect(
      timelineEntries.some(
        (e) => e.keys.join("+") === "U" && e.description.includes("スライド編集"),
      ),
    ).toBe(true);
    expect(
      timelineEntries.some(
        (e) => e.keys.join("+") === "T" && e.description.includes("リップルトリム"),
      ),
    ).toBe(true);

    recoveryStoreActions.setShortcutsModalOpen(true);
    const overlaysHtml = renderToStaticMarkup(
      createElement(StudioOverlays, { studio: baseStudio }),
    );
    expect(overlaysHtml).toContain("ロール編集");
    expect(overlaysHtml).toContain("スリップ編集");
    expect(overlaysHtml).toContain("スライド編集");
    expect(overlaysHtml).toContain("リップルトリム");
  });
});
