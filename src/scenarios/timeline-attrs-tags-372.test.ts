import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  applyClipAttributesToTarget,
  buildUndoGapCloseMoves,
  CLIP_ATTRIBUTE_CATEGORIES,
  CLIP_COLOR_TAGS,
  type ClipAttributeSelection,
  computeCloseGapsPlan,
  countClipsByColorTag,
  detectTrackGaps,
  extractClipAttributePayload,
  findClipsByColorTag,
  formatGapDurationSeconds,
  getClipColorTagMeta,
} from "../features/timeline/clipAttributesTagsEngine";
import {
  CLIP_ATTRS_TAGS_STORAGE_KEY,
  clipAttributesTagsActions,
  getClipAttributesTagsStoreSnapshot,
  resolveProjectClipAttributesTags,
} from "../features/timeline/clipAttributesTagsStore";
import { buildFilmLookPresetSpec } from "../features/timeline/filmLookEngine";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import type { StyledTransitionSpec } from "../features/timeline/proEditsStore";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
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
  overrides: Partial<TimelineClipDto_Serialize> = {},
): TimelineClipDto_Serialize {
  return {
    id,
    name,
    sourcePath: `/media/${id}.mp4`,
    startMs,
    durationMs,
    sourceInMs: 0,
    transform: {
      ...DEFAULT_CLIP_TRANSFORM,
      ...(overrides.transform ?? {}),
    },
    adjustment: {
      ...ZERO_CLIP_ADJUSTMENT,
      ...(overrides.adjustment ?? {}),
    },
    transitionIn: overrides.transitionIn ?? null,
    keyframes: overrides.keyframes ?? [],
    effects: overrides.effects ?? [],
    volumeDb: overrides.volumeDb ?? 0,
    audioGainDb: overrides.audioGainDb ?? 0,
    fadeInMs: overrides.fadeInMs ?? 0,
    fadeOutMs: overrides.fadeOutMs ?? 0,
    muted: overrides.muted ?? false,
    blendMode: overrides.blendMode ?? "normal",
  };
}

function makeVideoTrack(
  id: string,
  name: string,
  clips: TimelineClipDto_Serialize[],
): TimelineTrackDto_Serialize {
  return {
    id,
    name,
    kind: "video",
    muted: false,
    solo: false,
    visible: true,
    volumeDb: 0,
    gainDb: 0,
    pan: 0,
    clips,
    subtitleCues: [],
  };
}

function makeTimeline(
  projectId: string,
  tracks: TimelineTrackDto_Serialize[],
): TimelineSnapshotDto_Serialize {
  const maxEnd = tracks.reduce(
    (acc, tr) => Math.max(acc, ...tr.clips.map((c) => c.startMs + c.durationMs)),
    0,
  );
  return {
    projectId,
    width: 1920,
    height: 1080,
    fps: 30,
    totalDurationMs: maxEnd,
    activeMixPreset: "full_mix",
    audibleTrackIds: tracks.map((t) => t.id),
    tracks,
    duckingRules: [],
    revision: 1,
  };
}

function makeProject(id: string): ProjectSnapshotDto_Serialize {
  return {
    id,
    name: "Issue 372 Scenario Project",
    revision: 1,
    createdAt: "2026-12-22T00:00:00Z",
    updatedAt: "2026-12-22T00:00:00Z",
    filePath: null,
    canvas: {
      width: 1920,
      height: 1080,
      fps: 30,
      backgroundHex: "#101216",
    },
    crop: null,
    masterAdjustment: {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      sharpness: 0,
      vignette: 0,
    },
    layers: [],
    mediaPool: [],
    activeWorkspace: "timeline",
    canUndo: false,
    canRedo: false,
    previewUri: "",
  };
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const firstTrack = timeline.tracks[0];
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.7",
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
    projectFilePath: null,
    syncStatus: {
      mcpReady: true,
      cliReady: true,
      liveSyncEnabled: true,
      connectedProjectId: project.id,
      lastRevision: 1,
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
    selectedTrackId: firstTrack?.id ?? null,
    selectedClipId: firstTrack?.clips[0]?.id ?? null,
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
    updateClipAdjustment: asyncNoop,
    batchUpdateClipAdjustments: asyncNoop,
    setSelectedClipTransition: asyncNoop,
    setClipBlendMode: asyncNoop,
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

afterEach(() => {
  clipAttributesTagsActions.resetAll({ clearStorage: true });
});

describe("Issue #372: タイムライン属性選択ペースト・8色クリップタグ・空きギャップ一括詰め", () => {
  it("シナリオ1: Clip A からコピーした属性のうち colorGrade と opacityBlend のみを Clip B・Clip C へ選択ペーストし、未選択カテゴリを100%維持する", () => {
    const filmLookA = buildFilmLookPresetSpec("cinema_2383");
    const styledTransitionA: StyledTransitionSpec = {
      clipId: "clip_a",
      style: "light_leak",
      durationMs: 650,
      intensity: 0.9,
      colorHex: "#ff9d3b",
      angleDeg: null,
    };

    const clipA = makeClip("clip_a", "メイン撮影_A", 0, 3000, {
      adjustment: {
        exposure: 0.45,
        contrast: 0.28,
        highlights: -0.15,
        shadows: 0.22,
        saturation: 0.18,
        temperature: 0.3,
        tint: -0.05,
      },
      transform: {
        cropX: 0.05,
        cropY: 0.05,
        cropWidth: 0.9,
        cropHeight: 0.9,
        zoom: 1.45,
        panX: 0.2,
        panY: -0.15,
        rotationDeg: 12,
        opacity: 0.72,
      },
      blendMode: "screen",
      transitionIn: { kind: "fade", durationMs: 650 },
      effects: [
        {
          id: "eff_a_glow",
          kind: "glow",
          enabled: true,
          intensity: 0.65,
          colorHex: "#ffddaa",
          secondary: 0.2,
        },
      ],
      volumeDb: -3,
      audioGainDb: -3,
      fadeInMs: 400,
      fadeOutMs: 600,
      muted: true,
    });

    const styledTransitionB: StyledTransitionSpec = {
      clipId: "clip_b",
      style: "dip_black",
      durationMs: 500,
      intensity: 1,
      colorHex: "#000000",
      angleDeg: null,
    };

    const clipB = makeClip("clip_b", "サブ撮影_B", 3000, 2500, {
      adjustment: {
        exposure: -0.2,
        contrast: 0,
        highlights: 0,
        shadows: 0,
        saturation: -0.1,
        temperature: 0,
        tint: 0,
      },
      transform: {
        cropX: 0,
        cropY: 0,
        cropWidth: 0.75,
        cropHeight: 0.8,
        zoom: 1.15,
        panX: -0.35,
        panY: 0.1,
        rotationDeg: -7,
        opacity: 1,
      },
      blendMode: "normal",
      transitionIn: { kind: "dip_to_black", durationMs: 500 },
      effects: [
        {
          id: "eff_b_blur",
          kind: "gaussian_blur",
          enabled: true,
          intensity: 0.3,
          colorHex: null,
          secondary: null,
        },
      ],
      volumeDb: 2,
      audioGainDb: 2,
      fadeInMs: 100,
      fadeOutMs: 150,
      muted: false,
    });

    const clipC = makeClip("clip_c", "サブ撮影_C", 5500, 2500, {
      transform: {
        cropX: 0.1,
        cropY: 0.1,
        cropWidth: 0.8,
        cropHeight: 0.8,
        zoom: 0.9,
        panX: 0.12,
        panY: 0.08,
        rotationDeg: 4,
        opacity: 0.95,
      },
      blendMode: "multiply",
      transitionIn: { kind: "slide", durationMs: 350 },
    });

    const payload = extractClipAttributePayload(clipA, {
      filmLook: filmLookA,
      styledTransition: styledTransitionA,
    });

    const selectiveMask: ClipAttributeSelection = {
      colorGrade: true,
      transformCrop: false,
      opacityBlend: true,
      effects: false,
      transitions: false,
      audioGainFade: false,
    };

    const resultB = applyClipAttributesToTarget(clipB, payload, selectiveMask, {
      styledTransition: styledTransitionB,
    });
    const resultC = applyClipAttributesToTarget(clipC, payload, selectiveMask);

    // Checked categories: colorGrade & opacityBlend match Clip A
    expect(resultB.clip.adjustment).toEqual(clipA.adjustment);
    expect(resultB.filmLook?.presetId).toBe("cinema_2383");
    expect(resultB.clip.transform.opacity).toBeCloseTo(0.72, 4);
    expect(resultB.clip.blendMode).toBe("screen");

    expect(resultC.clip.adjustment).toEqual(clipA.adjustment);
    expect(resultC.clip.transform.opacity).toBeCloseTo(0.72, 4);
    expect(resultC.clip.blendMode).toBe("screen");

    // Unchecked categories on Clip B remain 100% unchanged!
    expect(resultB.clip.transform.zoom).toBe(1.15);
    expect(resultB.clip.transform.panX).toBe(-0.35);
    expect(resultB.clip.transform.panY).toBe(0.1);
    expect(resultB.clip.transform.rotationDeg).toBe(-7);
    expect(resultB.clip.transform.cropWidth).toBe(0.75);
    expect(resultB.clip.transform.cropHeight).toBe(0.8);
    expect(resultB.clip.transitionIn).toEqual({ kind: "dip_to_black", durationMs: 500 });
    expect(resultB.styledTransition).toEqual(styledTransitionB);
    expect(resultB.clip.effects).toEqual(clipB.effects);
    expect(resultB.clip.volumeDb).toBe(2);
    expect(resultB.clip.fadeInMs).toBe(100);
    expect(resultB.clip.fadeOutMs).toBe(150);
    expect(resultB.clip.muted).toBe(false);

    // Unchecked categories on Clip C remain 100% unchanged!
    expect(resultC.clip.transform.zoom).toBe(0.9);
    expect(resultC.clip.transform.rotationDeg).toBe(4);
    expect(resultC.clip.transitionIn).toEqual({ kind: "slide", durationMs: 350 });
  });

  it("シナリオ2: 8色タグ（オレンジ=Bロール / ブルー=メイン等）を付与して同色検索し、オレンジのクリップのみへ一括ペーストできる", () => {
    expect(CLIP_COLOR_TAGS).toHaveLength(8);
    expect(CLIP_ATTRIBUTE_CATEGORIES).toHaveLength(6);

    const projectId = "proj_tags_372";
    const clipMain1 = makeClip("c_main_1", "メインカメラ_1", 0, 2000, {
      adjustment: {
        ...ZERO_CLIP_ADJUSTMENT,
        exposure: 0.1,
      },
    });
    const clipBroll1 = makeClip("c_broll_1", "Bロール_街並み", 2000, 2000, {
      adjustment: {
        ...ZERO_CLIP_ADJUSTMENT,
        exposure: 0.6,
        contrast: 0.35,
        saturation: 0.25,
      },
    });
    const clipBroll2 = makeClip("c_broll_2", "Bロール_手元", 4000, 2000, {
      adjustment: {
        ...ZERO_CLIP_ADJUSTMENT,
        exposure: -0.3,
      },
    });
    const clipBroll3 = makeClip("c_broll_3", "Bロール_看板", 6000, 2000, {
      adjustment: {
        ...ZERO_CLIP_ADJUSTMENT,
        exposure: -0.1,
      },
    });

    const timeline = makeTimeline(projectId, [
      makeVideoTrack("v1", "V1", [clipMain1, clipBroll1, clipBroll2, clipBroll3]),
    ]);

    clipAttributesTagsActions.setClipTag(projectId, clipMain1.id, "blue");
    clipAttributesTagsActions.bulkSetClipTags(
      projectId,
      [clipBroll1.id, clipBroll2.id, clipBroll3.id],
      "orange",
    );

    const state = clipAttributesTagsActions.getProjectState(projectId);
    const orangeMatches = findClipsByColorTag(timeline, state.clipTags, "orange");
    const blueMatches = findClipsByColorTag(timeline, state.clipTags, "blue");
    const counts = countClipsByColorTag(timeline, state.clipTags);

    expect(orangeMatches.map((m) => m.clipId)).toEqual(["c_broll_1", "c_broll_2", "c_broll_3"]);
    expect(blueMatches.map((m) => m.clipId)).toEqual(["c_main_1"]);
    expect(counts.orange).toBe(3);
    expect(counts.blue).toBe(1);
    expect(getClipColorTagMeta("orange").label).toBe("オレンジ / Bロール");
    expect(getClipColorTagMeta("blue").label).toBe("ブルー / メイン");

    // Copy attributes from B-roll 1 and bulk paste to all other orange clips only
    const payload = extractClipAttributePayload(clipBroll1);
    const orangeOnlySelection: ClipAttributeSelection = {
      colorGrade: true,
      transformCrop: false,
      opacityBlend: false,
      effects: false,
      transitions: false,
      audioGainFade: false,
    };

    const orangeIdSet = new Set(orangeMatches.map((m) => m.clipId));
    const updatedTrackClips = timeline.tracks[0].clips.map((clip) => {
      if (!orangeIdSet.has(clip.id) || clip.id === clipBroll1.id) {
        return clip;
      }
      return applyClipAttributesToTarget(clip, payload, orangeOnlySelection).clip;
    });

    // Main (blue) clip untouched
    expect(updatedTrackClips[0].adjustment.exposure).toBe(0.1);
    // All orange clips now share B-roll 1 color grade
    expect(updatedTrackClips[2].adjustment.exposure).toBe(0.6);
    expect(updatedTrackClips[2].adjustment.contrast).toBe(0.35);
    expect(updatedTrackClips[3].adjustment.exposure).toBe(0.6);
    expect(updatedTrackClips[3].adjustment.saturation).toBe(0.25);
  });

  it("シナリオ3: 3クリップの空きギャップ（0..2000, 3500..5000, 6200..8000）を検出し、一括詰めと元位置への Undo 復元ができる", () => {
    const track = makeVideoTrack("v1", "V1", [
      makeClip("c1", "カット1", 0, 2000),
      makeClip("c2", "カット2", 3500, 1500),
      makeClip("c3", "カット3", 6200, 1800),
    ]);

    const analysis = detectTrackGaps(track);
    expect(analysis.gapCount).toBe(2);
    expect(analysis.totalGapMs).toBe(2700);
    expect(analysis.gaps[0]).toMatchObject({ startMs: 2000, endMs: 3500, durationMs: 1500 });
    expect(analysis.gaps[1]).toMatchObject({ startMs: 5000, endMs: 6200, durationMs: 1200 });
    expect(formatGapDurationSeconds(analysis.totalGapMs)).toBe("2.70秒");

    const plan = computeCloseGapsPlan(track);
    expect(plan.totalReclaimedMs).toBe(2700);
    expect(plan.shifts).toHaveLength(2);
    expect(plan.shifts[0]).toMatchObject({
      clipId: "c2",
      fromStartMs: 3500,
      toStartMs: 2000,
      deltaMs: -1500,
    });
    expect(plan.shifts[1]).toMatchObject({
      clipId: "c3",
      fromStartMs: 6200,
      toStartMs: 3500,
      deltaMs: -2700,
    });

    // Apply shifts to track and verify zero gaps & zero overlaps
    const shiftById = new Map(plan.shifts.map((s) => [s.clipId, s.toStartMs]));
    const closedTrack: TimelineTrackDto_Serialize = {
      ...track,
      clips: track.clips.map((c) => ({
        ...c,
        startMs: shiftById.get(c.id) ?? c.startMs,
      })),
    };

    expect(closedTrack.clips.map((c) => [c.startMs, c.startMs + c.durationMs])).toEqual([
      [0, 2000],
      [2000, 3500],
      [3500, 5300],
    ]);
    expect(detectTrackGaps(closedTrack).gapCount).toBe(0);

    // Undo restores exact original start positions in safe rightmost-first order
    expect(plan.undoSnapshot).not.toBeNull();
    const undoMoves = buildUndoGapCloseMoves(plan.undoSnapshot);
    expect(undoMoves.map((m) => [m.clipId, m.startMs])).toEqual([
      ["c3", 6200],
      ["c2", 3500],
    ]);

    const undoMap = new Map(undoMoves.map((m) => [m.clipId, m.startMs]));
    const restoredTrack: TimelineTrackDto_Serialize = {
      ...closedTrack,
      clips: closedTrack.clips.map((c) => ({
        ...c,
        startMs: undoMap.get(c.id) ?? c.startMs,
      })),
    };
    expect(restoredTrack.clips.map((c) => c.startMs)).toEqual([0, 3500, 6200]);

    // Optional leading gap support
    const leadingTrack = makeVideoTrack("v2", "V2", [
      makeClip("l1", "遅延開始1", 1200, 1000),
      makeClip("l2", "遅延開始2", 3000, 1000),
    ]);
    const leadingPlan = computeCloseGapsPlan(leadingTrack, { includeLeadingGap: true });
    expect(leadingPlan.gaps).toHaveLength(2);
    expect(leadingPlan.totalReclaimedMs).toBe(2000);
    expect(leadingPlan.shifts.map((s) => [s.clipId, s.toStartMs])).toEqual([
      ["l1", 0],
      ["l2", 1000],
    ]);
  });

  it("シナリオ4: ストア永続化・プロジェクト分離・参照安定性・TimelineInspector 既定折りたたみと MultiTrackTimeline 色タグ帯を検証する", () => {
    // 1. Referential stability & multi-project persistence
    const snap1 = getClipAttributesTagsStoreSnapshot();
    const snap2 = getClipAttributesTagsStoreSnapshot();
    expect(snap1).toBe(snap2);

    const projectA = makeProject("proj_store_a");
    const projectB = makeProject("proj_store_b");

    const clip1 = makeClip("clip_1", "カット1", 0, 2000);
    const clip2 = makeClip("clip_2", "カット2", 3500, 1500);
    const clip3 = makeClip("clip_3", "カット3", 6200, 1800);
    const timelineA = makeTimeline(projectA.id, [
      makeVideoTrack("v1", "V1", [clip1, clip2, clip3]),
    ]);

    clipAttributesTagsActions.setClipTag(projectA.id, clip1.id, "orange");
    clipAttributesTagsActions.setClipTag(projectA.id, clip2.id, "blue");
    clipAttributesTagsActions.setActiveColorFilter(projectA.id, "orange");
    clipAttributesTagsActions.copyAttributesFromClip(projectA.id, {
      sourceTrackId: "v1",
      sourceClipId: clip1.id,
      sourceClipName: clip1.name,
      copiedAtMs: 123456,
      payload: extractClipAttributePayload(clip1),
    });

    const gapPlan = computeCloseGapsPlan(timelineA.tracks[0]);
    if (gapPlan.undoSnapshot) {
      clipAttributesTagsActions.recordGapCloseUndo(projectA.id, gapPlan.undoSnapshot);
    }

    // Project B stays isolated
    expect(
      resolveProjectClipAttributesTags(getClipAttributesTagsStoreSnapshot(), projectB.id).clipTags,
    ).toEqual({});

    // Persisted in localStorage (if available in test environment) and survives hydrate
    if (typeof globalThis.localStorage !== "undefined") {
      const raw = globalThis.localStorage.getItem(CLIP_ATTRS_TAGS_STORAGE_KEY);
      expect(raw).toContain("proj_store_a");
      clipAttributesTagsActions.resetAll({ clearStorage: false });
      clipAttributesTagsActions.hydrateFromStorage();
      const restored = clipAttributesTagsActions.getProjectState(projectA.id);
      expect(restored.clipTags[clip1.id]).toBe("orange");
      expect(restored.clipTags[clip2.id]).toBe("blue");
      expect(restored.activeColorFilter).toBe("orange");
      expect(restored.copiedAttributes?.sourceClipName).toBe("カット1");
      expect(restored.lastGapCloseUndo?.reclaimedMs).toBe(2700);
    }

    // 2. TimelineInspector default collapsed <details open={false}>
    const studioA = buildMockStudio(projectA, timelineA);
    const collapsedHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: studioA }),
    );
    expect(collapsedHtml).toContain('data-testid="inspector-clip-attrs-tags-details"');
    expect(collapsedHtml).toContain("属性コピー・色タグ・ギャップ詰め");
    expect(collapsedHtml).not.toMatch(/data-testid="inspector-clip-attrs-tags-details"[^>]*open/);

    // 3. Expanded inspector renders all controls & gap readout
    const expandedHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: studioA, initialAttrsTagsOpen: true }),
    );
    expect(expandedHtml).toContain("選択クリップから属性をコピー");
    expect(expandedHtml).toContain("色調・コントラスト");
    expect(expandedHtml).toContain("変形・切り抜き");
    expect(expandedHtml).toContain("不透明度・描画モード");
    expect(expandedHtml).toContain("エフェクト");
    expect(expandedHtml).toContain("切り替わり演出");
    expect(expandedHtml).toContain("音量・フェード");
    expect(expandedHtml).toContain("同色クリップを一覧表示・選択");
    expect(expandedHtml).toContain("空きギャップ 2箇所・合計 2.70秒");
    expect(expandedHtml).toContain("ギャップを一括で詰める");
    expect(expandedHtml).toContain("詰める前へ戻す");

    // 4. MultiTrackTimeline renders 3px top color strip and filter dimming
    const timelineHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: studioA }),
    );
    expect(timelineHtml).toContain(`data-testid="clip-color-tag-strip-${clip1.id}"`);
    expect(timelineHtml).toContain(`data-testid="clip-color-tag-strip-${clip2.id}"`);
    expect(timelineHtml).not.toContain(`data-testid="clip-color-tag-strip-${clip3.id}"`);
    // activeColorFilter is "orange" -> clip2 (blue) & clip3 (none) are dimmed, clip1 (orange) is not
    expect(timelineHtml).toContain('data-color-filter-dimmed="true"');
  });
});
