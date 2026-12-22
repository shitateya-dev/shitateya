import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  type MediaPoolItem,
  ZERO_CLIP_ADJUSTMENT,
} from "../app/studioTypes";
import {
  applyCreativePresetToStudio,
  executeDropMediaAssetOnClient,
  executeDropOsFilesOnClient,
  type StudioStateController,
} from "../app/useStudioState";
import { PresetsBrowserPanel } from "../features/presets/PresetsBrowserPanel";
import { findBuiltinPreset } from "../features/presets/presetCatalog";
import { MediaPool } from "../features/timeline/MediaPool";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import { ProEditsInspectorTab } from "../features/timeline/ProEditsInspectorTab";
import {
  getProEditsState,
  proEditsStoreActions,
  TRANSITION_STYLE_CATALOG,
} from "../features/timeline/proEditsStore";
import {
  areTrackKindsCompatibleForClipMove,
  classifyDroppedFileKind,
  clearActiveTimelineDragSession,
  computeDropTimeMs,
  hasMediaAssetDragType,
  hasOsFileDragType,
  hasPresetDragType,
  inferTransitionStyleFromCreativePreset,
  isAssetKindCompatibleWithTrackKind,
  isPresetCompatibleWithTrackKind,
  parseMediaAssetDragPayload,
  parsePresetDragPayload,
  readMediaAssetDragPayload,
  readPresetDragPayload,
  resolveBestTrackForAssetKind,
  resolveTargetTrackForVerticalDrag,
  SHITATEYA_MEDIA_ASSET_MIME,
  SHITATEYA_PRESET_MIME,
  serializeMediaAssetDragPayload,
  serializePresetDragPayload,
  type TrackRowRect,
  VERTICAL_TRACK_DRAG_THRESHOLD_PX,
  writeMediaAssetDragPayload,
  writePresetDragPayload,
} from "../features/timeline/timelineDirectDnd";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

afterEach(() => {
  clearActiveTimelineDragSession();
  for (const clipId of Object.keys(getProEditsState().styledTransitions)) {
    proEditsStoreActions.setStyledTransition(clipId, null);
  }
});

function buildMockStudioForDnd(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  mediaPool: MediaPoolItem[],
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const firstTrack = timeline.tracks[0];
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.18",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
    activeStudioMode: "timeline",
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
    mediaAssets: project.mediaPool,
    mediaPool,
    mediaThumbUrls: new Map(),
    compactDrawer: "media",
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
    dropMediaAssetToTimeline: async () => null,
    dropOsFilesToTimeline: async () => 0,
    setClipTransitionForTarget: asyncNoop,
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
  };
}

describe("Issue #376 Slice B: Timeline Direct Drag-and-Drop Scenarios", () => {
  it("Test 1: MediaPool & Preset payload codec + track kind compatibility matrix", () => {
    // Media asset payload round-trip
    const encodedMedia = serializeMediaAssetDragPayload({
      assetId: "asset_hero_01",
      kind: "video",
      name: "hero_shot.mp4",
      durationMs: 8400,
      sourcePath: "/media/hero_shot.mp4",
    });
    const decodedMedia = parseMediaAssetDragPayload(encodedMedia);
    expect(decodedMedia).toEqual({
      assetId: "asset_hero_01",
      kind: "video",
      name: "hero_shot.mp4",
      durationMs: 8400,
      sourcePath: "/media/hero_shot.mp4",
    });
    expect(parseMediaAssetDragPayload("not-json")).toBeNull();
    expect(parseMediaAssetDragPayload(JSON.stringify({ assetId: "" }))).toBeNull();

    // Preset payload round-trip
    const encodedPreset = serializePresetDragPayload({
      presetId: "builtin_transition_whip_zoom_in",
      category: "transition",
      name: "ホイップズームイン",
      transitionStyle: "whip_zoom_in",
      durationMs: 350,
    });
    expect(parsePresetDragPayload(encodedPreset)).toEqual({
      presetId: "builtin_transition_whip_zoom_in",
      category: "transition",
      name: "ホイップズームイン",
      transitionStyle: "whip_zoom_in",
      durationMs: 350,
    });
    expect(parsePresetDragPayload(JSON.stringify({ presetId: "p1" }))).toBeNull();

    // DataTransfer write + dragover session fallback (browsers block getData during dragover)
    const bag = new Map<string, string>();
    const dtWrite = {
      effectAllowed: "none" as DataTransfer["effectAllowed"],
      setData(format: string, data: string) {
        bag.set(format, data);
      },
    };
    writeMediaAssetDragPayload(dtWrite, {
      assetId: "asset_bgm",
      kind: "audio",
      name: "synth_bgm.mp3",
      durationMs: 12000,
    });
    expect(bag.has(SHITATEYA_MEDIA_ASSET_MIME)).toBe(true);
    expect(
      hasMediaAssetDragType({
        types: [SHITATEYA_MEDIA_ASSET_MIME],
        getData: () => "",
      }),
    ).toBe(true);
    // Falls back to active drag session when getData() returns "" during dragover
    expect(
      readMediaAssetDragPayload({
        types: [SHITATEYA_MEDIA_ASSET_MIME],
        getData: () => "",
      })?.assetId,
    ).toBe("asset_bgm");
    expect(hasOsFileDragType({ types: [SHITATEYA_MEDIA_ASSET_MIME] })).toBe(false);

    clearActiveTimelineDragSession();
    const presetBag = new Map<string, string>();
    writePresetDragPayload(
      {
        setData(format, data) {
          presetBag.set(format, data);
        },
      },
      {
        presetId: "transition_style:spin",
        category: "transition",
        name: "スピン",
        transitionStyle: "spin",
      },
    );
    expect(presetBag.has(SHITATEYA_PRESET_MIME)).toBe(true);
    expect(hasPresetDragType({ types: [SHITATEYA_PRESET_MIME] })).toBe(true);
    expect(readPresetDragPayload({ types: [SHITATEYA_PRESET_MIME], getData: () => "" })?.name).toBe(
      "スピン",
    );

    // Track kind compatibility matrix
    for (const visualKind of [
      "video",
      "photo",
      "image",
      "composite",
      "psd",
      "model3d",
      "Video",
      "Image",
      "Model3d",
    ] as const) {
      expect(isAssetKindCompatibleWithTrackKind(visualKind, "video")).toBe(true);
      expect(isAssetKindCompatibleWithTrackKind(visualKind, "Video")).toBe(true);
      expect(isAssetKindCompatibleWithTrackKind(visualKind, "audio_bgm")).toBe(false);
      expect(isAssetKindCompatibleWithTrackKind(visualKind, "audio_ambient")).toBe(false);
      expect(isAssetKindCompatibleWithTrackKind(visualKind, "audio_sfx")).toBe(false);
      expect(isAssetKindCompatibleWithTrackKind(visualKind, "subtitle")).toBe(false);
    }

    for (const audioTrack of [
      "audio_bgm",
      "audio_ambient",
      "audio_sfx",
      "AudioBgm",
      "AudioAmbient",
      "AudioSfx",
    ] as const) {
      expect(isAssetKindCompatibleWithTrackKind("audio", audioTrack)).toBe(true);
      expect(isAssetKindCompatibleWithTrackKind("Audio", audioTrack)).toBe(true);
    }
    expect(isAssetKindCompatibleWithTrackKind("audio", "video")).toBe(false);
    expect(isAssetKindCompatibleWithTrackKind("audio", "subtitle")).toBe(false);

    expect(isAssetKindCompatibleWithTrackKind("subtitle", "subtitle")).toBe(true);
    expect(isAssetKindCompatibleWithTrackKind("Subtitle", "Subtitle")).toBe(true);
    expect(isAssetKindCompatibleWithTrackKind("subtitle", "video")).toBe(false);
    expect(isAssetKindCompatibleWithTrackKind("subtitle", "audio_bgm")).toBe(false);

    // Transitions are clip-level presets, never raw media tracks
    expect(isAssetKindCompatibleWithTrackKind("transition", "video")).toBe(false);
    expect(isPresetCompatibleWithTrackKind("transition", "video")).toBe(true);
    expect(isPresetCompatibleWithTrackKind("audio_mix", "audio_bgm")).toBe(true);
    expect(isPresetCompatibleWithTrackKind("transition", "audio_bgm")).toBe(false);

    // OS file kind classification
    expect(classifyDroppedFileKind("interview.mp4", "video/mp4")).toBe("video");
    expect(classifyDroppedFileKind("bg_music.wav", "audio/wav")).toBe("audio");
    expect(classifyDroppedFileKind("logo.png", "image/png")).toBe("image");
    expect(classifyDroppedFileKind("product.glb")).toBe("model3d");
    expect(classifyDroppedFileKind("captions.srt")).toBe("subtitle");
  });

  it("Test 2: Drop timestamp calculation with magnetic snap to playhead and adjacent clip edges", () => {
    const laneRect = { left: 200, width: 1000 };
    const pxPerSecond = 100; // 100px = 1000ms (1px = 10ms)

    // Exact drop with scrollLeft=0, no snap targets -> clientX=450 => offsetX=250 => 2500ms
    const unsnapped = computeDropTimeMs(450, laneRect, pxPerSecond, 0, [], 10);
    expect(unsnapped).toEqual({
      startMs: 2500,
      rawTimeMs: 2500,
      guideX: 250,
      snapped: false,
      snapGuideMs: null,
    });

    // Accounts for horizontal scrollLeft=300px -> clientX=450 => offsetX=550 => 5500ms
    const scrolled = computeDropTimeMs(450, laneRect, pxPerSecond, 300, [], 10);
    expect(scrolled.startMs).toBe(5500);
    expect(scrolled.guideX).toBe(550);

    // Magnetic snap to playhead (4000ms) when dropping at 3940ms (6px away <= 10px threshold)
    const snappedPlayhead = computeDropTimeMs(
      200 + 394,
      laneRect,
      pxPerSecond,
      0,
      [0, 4000, 8000],
      10,
    );
    expect(snappedPlayhead.snapped).toBe(true);
    expect(snappedPlayhead.startMs).toBe(4000);
    expect(snappedPlayhead.snapGuideMs).toBe(4000);
    expect(snappedPlayhead.guideX).toBe(400);

    // Magnetic snap to adjacent clip end (8000ms) when dropping at 8080ms (8px away <= 10px)
    const snappedEdge = computeDropTimeMs(200 + 808, laneRect, pxPerSecond, 0, [0, 4000, 8000], 10);
    expect(snappedEdge.snapped).toBe(true);
    expect(snappedEdge.startMs).toBe(8000);
    expect(snappedEdge.guideX).toBe(800);

    // Beyond snap threshold (15px away > 10px) stays unsnapped
    const outsideSnap = computeDropTimeMs(200 + 415, laneRect, pxPerSecond, 0, [0, 4000, 8000], 10);
    expect(outsideSnap.snapped).toBe(false);
    expect(outsideSnap.startMs).toBe(4150);
    expect(outsideSnap.snapGuideMs).toBeNull();

    // Left of lane clamps cleanly to 0ms
    const clampedLeft = computeDropTimeMs(120, laneRect, pxPerSecond, 0, [4000], 10);
    expect(clampedLeft.startMs).toBe(0);
    expect(clampedLeft.guideX).toBe(0);
  });

  it("Test 3: Cross-track vertical drag resolution (V1<->V2 allowed, V1->A1 blocked, jitter guarded)", () => {
    // Visual top-to-bottom order in MultiTrackTimeline: V2, V1, S1, A1, A2, A3
    const rows: TrackRowRect[] = [
      { trackId: "v2", trackKind: "video", top: 500, bottom: 542 },
      { trackId: "v1", trackKind: "video", top: 542, bottom: 584 },
      { trackId: "sub_1", trackKind: "subtitle", top: 584, bottom: 626 },
      { trackId: "a_bgm", trackKind: "audio_bgm", top: 626, bottom: 668 },
      { trackId: "a_ambient", trackKind: "audio_ambient", top: 668, bottom: 710 },
      { trackId: "a_sfx", trackKind: "audio_sfx", top: 710, bottom: 752 },
    ];

    // V1 -> V2 vertical drag (pointer moves up from y=563 to y=520) -> ALLOWED
    const v1ToV2 = resolveTargetTrackForVerticalDrag(520, rows, "video", {
      sourceTrackId: "v1",
      startPointerY: 563,
    });
    expect(v1ToV2).toEqual({
      targetTrackId: "v2",
      hoveredTrackId: "v2",
      isCrossTrack: true,
      compatible: true,
    });

    // V2 -> V1 vertical drag -> ALLOWED
    const v2ToV1 = resolveTargetTrackForVerticalDrag(565, rows, "video", {
      sourceTrackId: "v2",
      startPointerY: 520,
    });
    expect(v2ToV1.targetTrackId).toBe("v1");
    expect(v2ToV1.isCrossTrack).toBe(true);
    expect(v2ToV1.compatible).toBe(true);

    // V1 -> A1 (video clip dragged over audio lane) -> BLOCKED (stays on v1)
    const v1ToA1 = resolveTargetTrackForVerticalDrag(645, rows, "video", {
      sourceTrackId: "v1",
      startPointerY: 563,
    });
    expect(v1ToA1).toEqual({
      targetTrackId: "v1",
      hoveredTrackId: "a_bgm",
      isCrossTrack: false,
      compatible: false,
    });

    // V1 -> S1 (subtitle) -> BLOCKED
    const v1ToSub = resolveTargetTrackForVerticalDrag(605, rows, "video", {
      sourceTrackId: "v1",
      startPointerY: 563,
    });
    expect(v1ToSub.compatible).toBe(false);
    expect(v1ToSub.targetTrackId).toBe("v1");
    expect(v1ToSub.hoveredTrackId).toBe("sub_1");

    // A1 (audio_bgm) -> A2 (audio_ambient) -> ALLOWED
    const a1ToA2 = resolveTargetTrackForVerticalDrag(688, rows, "audio_bgm", {
      sourceTrackId: "a_bgm",
      startPointerY: 645,
    });
    expect(a1ToA2.targetTrackId).toBe("a_ambient");
    expect(a1ToA2.isCrossTrack).toBe(true);
    expect(a1ToA2.compatible).toBe(true);

    // Small vertical jitter (< VERTICAL_TRACK_DRAG_THRESHOLD_PX) near V1/V2 edge stays on V1!
    const jitterRes = resolveTargetTrackForVerticalDrag(
      540, // technically 2px inside V2 rect, but only 8px from startPointerY=548
      rows,
      "video",
      {
        sourceTrackId: "v1",
        startPointerY: 548,
        verticalThresholdPx: VERTICAL_TRACK_DRAG_THRESHOLD_PX,
      },
    );
    expect(jitterRes.targetTrackId).toBe("v1");
    expect(jitterRes.isCrossTrack).toBe(false);
    expect(jitterRes.compatible).toBe(true);

    expect(areTrackKindsCompatibleForClipMove("video", "video")).toBe(true);
    expect(areTrackKindsCompatibleForClipMove("audio_bgm", "audio_sfx")).toBe(true);
    expect(areTrackKindsCompatibleForClipMove("video", "audio_bgm")).toBe(false);
    expect(areTrackKindsCompatibleForClipMove("video", "subtitle")).toBe(false);
  });

  it("Test 4: End-to-end client integration (MediaPool drop, OS file auto-route drop, V1->V2 drag, Preset drop) + draggable UI markup", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Direct DnD Scenario #376",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    await client.setWorkspace({ projectId: project.id, workspace: "timeline" });
    const addedMedia = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/main_clip.mp4", "/media/overlay_title.png", "/media/bgm_loop.mp3"],
    });
    let currentProject = addedMedia.project;
    let currentTimeline = await client.getTimeline(project.id);

    const videoAsset = currentProject.mediaPool.find((a) => a.name === "main_clip.mp4");
    const imageAsset = currentProject.mediaPool.find((a) => a.name === "overlay_title.png");
    const audioAsset = currentProject.mediaPool.find((a) => a.name === "bgm_loop.mp3");
    expect(videoAsset).toBeDefined();
    expect(imageAsset).toBeDefined();
    expect(audioAsset).toBeDefined();
    if (!videoAsset || !imageAsset || !audioAsset) return;

    // 4a. MediaPool -> Timeline direct drop onto exact trackId & startMs
    const dropV1 = await executeDropMediaAssetOnClient({
      client,
      project: currentProject,
      timeline: currentTimeline,
      assetId: videoAsset.id,
      kind: "video",
      name: videoAsset.name,
      durationMs: 6000,
      sourcePath: videoAsset.path,
      trackId: "v1",
      startMs: 1000,
    });
    expect(dropV1).not.toBeNull();
    if (!dropV1) return;
    currentTimeline = dropV1.timeline;
    expect(dropV1.trackId).toBe("v1");
    expect(dropV1.placedClip.startMs).toBe(1000);

    const dropV2 = await executeDropMediaAssetOnClient({
      client,
      project: currentProject,
      timeline: currentTimeline,
      assetId: imageAsset.id,
      kind: "photo",
      name: imageAsset.name,
      durationMs: 4000,
      sourcePath: imageAsset.path,
      trackId: "v2",
      startMs: 2500,
    });
    expect(dropV2).not.toBeNull();
    if (!dropV2) return;
    currentTimeline = dropV2.timeline;
    expect(dropV2.trackId).toBe("v2");
    expect(dropV2.placedClip.startMs).toBe(2500);

    // Incompatible drop (audio onto video track) is rejected cleanly
    const rejectedAudioOnV1 = await executeDropMediaAssetOnClient({
      client,
      project: currentProject,
      timeline: currentTimeline,
      assetId: audioAsset.id,
      kind: "audio",
      name: audioAsset.name,
      durationMs: 12000,
      sourcePath: audioAsset.path,
      trackId: "v1",
      startMs: 0,
    });
    expect(rejectedAudioOnV1).toBeNull();

    // 4b. OS File -> Timeline direct drop imports into MediaPool & auto-routes mismatched track
    const osDropRes = await executeDropOsFilesOnClient({
      client,
      project: currentProject,
      timeline: currentTimeline,
      files: [
        { name: "voiceover.wav", type: "audio/wav", path: "local://voiceover.wav" },
        { name: "cutaway.mp4", type: "video/mp4", path: "local://cutaway.mp4" },
      ],
      preferredTrackId: "v1",
      startMs: 8000,
    });
    expect(osDropRes).not.toBeNull();
    if (!osDropRes) return;
    currentProject = osDropRes.project;
    currentTimeline = osDropRes.timeline;

    // Both files imported into MediaPool
    expect(currentProject.mediaPool.some((a) => a.name === "voiceover.wav")).toBe(true);
    expect(currentProject.mediaPool.some((a) => a.name === "cutaway.mp4")).toBe(true);
    // Audio file dropped onto V1 was auto-routed to audio_bgm!
    const audioPlacement = osDropRes.placements.find((p) => p.clip.name === "voiceover.wav");
    expect(audioPlacement?.trackId).toBe("a_bgm");
    expect(audioPlacement?.autoRouted).toBe(true);
    expect(audioPlacement?.clip.startMs).toBe(8000);
    // Video file dropped onto V1 stayed on V1 at 8000ms!
    const videoPlacement = osDropRes.placements.find((p) => p.clip.name === "cutaway.mp4");
    expect(videoPlacement?.trackId).toBe("v1");
    expect(videoPlacement?.autoRouted).toBe(false);
    expect(videoPlacement?.clip.startMs).toBe(8000);

    // Best track resolver check
    expect(resolveBestTrackForAssetKind(currentTimeline.tracks, "audio", "v2")?.track.id).toBe(
      "a_bgm",
    );
    expect(resolveBestTrackForAssetKind(currentTimeline.tracks, "video", "v2")?.track.id).toBe(
      "v2",
    );

    // 4c. Cross-track vertical clip drag (move V1 clip -> V2 at 12000ms)
    currentTimeline = await client.moveTimelineClip({
      projectId: currentProject.id,
      fromTrackId: "v1",
      clipId: dropV1.placedClip.id,
      toTrackId: "v2",
      targetStartMs: 12000,
    });
    const v1AfterMove = currentTimeline.tracks.find((t) => t.id === "v1");
    const v2AfterMove = currentTimeline.tracks.find((t) => t.id === "v2");
    expect(v1AfterMove?.clips.some((c) => c.id === dropV1.placedClip.id)).toBe(false);
    const movedClip = v2AfterMove?.clips.find((c) => c.id === dropV1.placedClip.id);
    expect(movedClip?.startMs).toBe(12000);

    // Incompatible cross-track move (V2 -> audio_bgm) is rejected by client
    await expect(
      client.moveTimelineClip({
        projectId: currentProject.id,
        fromTrackId: "v2",
        clipId: dropV1.placedClip.id,
        toTrackId: "a_bgm",
        targetStartMs: 12000,
      }),
    ).rejects.toThrow(/Incompatible track kind/);

    // 4d. Preset / Transition Card -> Clip direct drop applies to targeted clip on V2
    const whipPreset = findBuiltinPreset("builtin_transition_whip_zoom_in");
    expect(whipPreset).toBeDefined();
    if (!whipPreset) return;
    expect(inferTransitionStyleFromCreativePreset(whipPreset)).toBe("whip_zoom_in");

    const presetResult = await applyCreativePresetToStudio(whipPreset, {
      client,
      project: currentProject,
      timeline: currentTimeline,
      workspace: "timeline",
      selectedTrackId: "v2",
      selectedClipId: dropV2.placedClip.id,
      selectedSubtitleCueId: null,
      playheadMs: 2500,
    });
    expect(presetResult.timeline).not.toBeNull();
    currentTimeline = presetResult.timeline ?? currentTimeline;
    const styledClip = currentTimeline.tracks
      .find((t) => t.id === "v2")
      ?.clips.find((c) => c.id === dropV2.placedClip.id);
    expect(styledClip?.transitionIn).not.toBeNull();
    expect(styledClip?.keyframes.length).toBeGreaterThan(0);

    // Styled transition card direct drop updates proEditsStore
    proEditsStoreActions.setStyledTransition(dropV2.placedClip.id, {
      clipId: dropV2.placedClip.id,
      style: "light_leak",
      durationMs: 550,
      intensity: 1,
      colorHex: "#ff9d3b",
      angleDeg: null,
    });
    expect(getProEditsState().styledTransitions[dropV2.placedClip.id]?.style).toBe("light_leak");

    // 4e. UI SSR check: draggable attributes & lane testids present across MediaPool, Presets, ProEdits, MultiTrackTimeline
    const poolItems: MediaPoolItem[] = currentProject.mediaPool.map((asset) => ({
      id: asset.id,
      name: asset.name,
      kind: asset.kind === "audio" ? "audio" : asset.kind === "video" ? "video" : "photo",
      assetKind: asset.kind,
      sourcePath: asset.path,
      durationMs: asset.durationMs ?? 5000,
      suggestedTrackKind: asset.kind === "audio" ? "audio_bgm" : "video",
      accentHex: "#3b82c4",
    }));
    const studioMock = buildMockStudioForDnd(currentProject, currentTimeline, poolItems);

    const mediaPoolHtml = renderToStaticMarkup(createElement(MediaPool, { studio: studioMock }));
    expect(mediaPoolHtml).toContain(`data-testid="media-asset-row-${videoAsset.id}"`);
    expect(mediaPoolHtml).toContain('draggable="true"');
    expect(mediaPoolHtml).toContain('data-draggable-kind="media-asset"');

    const presetsHtml = renderToStaticMarkup(
      createElement(PresetsBrowserPanel, { activeStudioMode: "timeline" }),
    );
    expect(presetsHtml).toContain('data-preset-draggable="true"');
    expect(presetsHtml).toContain('draggable="true"');

    // ProEdits transition cards remain draggable even with selectedClip=null
    const proEditsHtml = renderToStaticMarkup(
      createElement(ProEditsInspectorTab, { studio: studioMock, selectedClip: null }),
    );
    for (const style of TRANSITION_STYLE_CATALOG) {
      expect(proEditsHtml).toContain(`data-testid="transition-style-${style.id}"`);
    }
    expect(proEditsHtml).toContain('data-transition-draggable="true"');

    const timelineHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: studioMock }),
    );
    expect(timelineHtml).toContain('data-testid="timeline-track-lane-v1"');
    expect(timelineHtml).toContain('data-testid="timeline-track-lane-v2"');
    expect(timelineHtml).toContain('data-testid="timeline-track-lane-a_bgm"');
    expect(timelineHtml).toContain(`data-clip-id="${dropV2.placedClip.id}"`);

    // Ensure DEFAULT_CLIP_TRANSFORM & ZERO_CLIP_ADJUSTMENT stay clean
    expect(DEFAULT_CLIP_TRANSFORM.zoom).toBe(1);
    expect(ZERO_CLIP_ADJUSTMENT.exposure).toBe(0);
  });
});
