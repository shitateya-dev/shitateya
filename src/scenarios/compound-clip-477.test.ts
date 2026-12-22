import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient, type ExtendedStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  compoundSequenceStoreActions,
  getActiveEditableContext,
  getCompoundSequenceState,
  hydrateCompoundClipsFromTimelineSnapshot,
  resetCompoundSequenceState,
} from "../features/timeline/compoundSequenceStore";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import { timelineEditingStoreActions } from "../features/timeline/timelineEditingMath";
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

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.22",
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
    previewScale: "full",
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

describe("Issue #477: 1段ネスト複合クリップの保存再読込・個別選択・ロゴ差し替え・Undo・作品設定保持", () => {
  beforeEach(() => {
    resetCompoundSequenceState();
    timelineEditingStoreActions.clearClipSelection();
  });

  it("複合クリップ作成→保存再読込復元→内部入り→ロゴ個別選択＆差し替え→Undo→展開まで前後尺と作品設定を保持する", async () => {
    const client = createBrowserStudioClient() as ExtendedStudioClient;
    const project = await client.createProject({
      name: "OpeningReuse477",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "clip_before",
        name: "前の場面",
        sourcePath: "/assets/before.mp4",
        startMs: 0,
        durationMs: 2000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "clip_scene_bg",
        name: "場面背景",
        sourcePath: "/assets/scene_bg.mp4",
        startMs: 2000,
        durationMs: 3000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "clip_after",
        name: "後の場面",
        sourcePath: "/assets/after.mp4",
        startMs: 5000,
        durationMs: 2000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v2",
      placementMode: "exact",
      clip: {
        id: "clip_logo",
        name: "赤ロゴ",
        sourcePath: "/assets/logo_red.png",
        startMs: 2000,
        durationMs: 3000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "a_ambient",
      placementMode: "exact",
      clip: {
        id: "clip_voice",
        name: "場面ナレーション",
        sourcePath: "/assets/voice.wav",
        startMs: 2000,
        durationMs: 3000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    // 作品設定（人物・場所・衣装）を場面背景カットへ付与
    await client.setClipSceneSettings?.({
      projectId: project.id,
      clipId: "clip_scene_bg",
      sceneSettingRefs: {
        characterIds: ["char_hana", "char_ren"],
        locationId: "loc_station_rooftop",
        costumeId: "costume_winter_coat",
      },
    });

    // 1. Rust 正本互換 IPC で 1 段ネスト複合クリップを作成
    const created = await client.createCompoundClip?.({
      projectId: project.id,
      compoundId: "cmp_opening",
      name: "オープニング場面",
      selections: [
        { trackId: "v1", clipId: "clip_scene_bg" },
        { trackId: "v2", clipId: "clip_logo" },
        { trackId: "a_ambient", clipId: "clip_voice" },
      ],
    });
    if (!created) throw new Error("Expected createCompoundClip result");
    expect(created.compoundId).toBe("cmp_opening");
    expect(created.timeline.totalDurationMs).toBe(7000);
    expect(created.timeline.compoundDefinitions?.cmp_opening?.tracks).toHaveLength(3);

    // 2段ネストは拒否される
    await expect(
      client.createCompoundClip?.({
        projectId: project.id,
        selections: [{ trackId: "v1", clipId: "cmp_opening" }],
      }),
    ).rejects.toThrow(/1-level/);

    // 2. .sht 保存→再読込相当: ストアを完全リセットして timeline.compoundDefinitions から復元
    resetCompoundSequenceState();
    const hydratedMap = hydrateCompoundClipsFromTimelineSnapshot(created.timeline);
    expect(Object.keys(hydratedMap)).toEqual(["cmp_opening"]);
    expect(hydratedMap.cmp_opening.containedClips).toHaveLength(3);

    compoundSequenceStoreActions.initFromTimeline(created.timeline, {
      initialSequenceName: "メイン本編",
    });

    // 親タイムラインで複合クリップを選ぶと Inspector に「複合クリップ（内包 3 クリップ）」「中身を開く」が出る
    const parentInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, created.timeline, {
          selectedTrackId: "v1",
          selectedClipId: "cmp_opening",
        }),
      }),
    );
    expect(parentInspectorHtml).toContain('data-testid="inspector-compound-summary"');
    expect(parentInspectorHtml).toContain("内包 3 クリップ");
    expect(parentInspectorHtml).toContain('data-testid="inspector-open-compound-btn"');

    // 3. 複合クリップの中へ入り、映像・ロゴ・音を個別に表示・選択できる
    compoundSequenceStoreActions.openCompoundClip("cmp_opening");
    const insideCtx = getActiveEditableContext(getCompoundSequenceState());
    expect(insideCtx.depth).toBe(1);
    expect(insideCtx.currentCompound?.id).toBe("cmp_opening");

    const insideTimelineHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: buildMockStudio(project, created.timeline),
      }),
    );
    expect(insideTimelineHtml).toContain('data-testid="compound-breadcrumb-nav"');
    expect(insideTimelineHtml).toContain('data-clip-id="clip_scene_bg"');
    expect(insideTimelineHtml).toContain('data-clip-id="clip_logo"');
    expect(insideTimelineHtml).toContain('data-clip-id="clip_voice"');
    expect(insideTimelineHtml).not.toContain('data-clip-id="clip_before"');
    expect(insideTimelineHtml).not.toContain('data-clip-id="clip_after"');

    // 場面背景カットを選ぶと人物・場所・衣装の指定がインスペクタへ表示される
    const bgInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, created.timeline, {
          selectedTrackId: "v1",
          selectedClipId: "clip_scene_bg",
        }),
      }),
    );
    expect(bgInspectorHtml).toContain('data-testid="inspector-clip-scene-settings"');
    expect(bgInspectorHtml).toContain("char_hana");
    expect(bgInspectorHtml).toContain("loc_station_rooftop");
    expect(bgInspectorHtml).toContain("costume_winter_coat");

    // ロゴクリップを選ぶと素材差し替え UI がインスペクタへ表示される
    const logoInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, created.timeline, {
          selectedTrackId: "v2",
          selectedClipId: "clip_logo",
        }),
      }),
    );
    expect(logoInspectorHtml).toContain('data-testid="inspector-nested-clip-panel"');
    expect(logoInspectorHtml).toContain('data-testid="nested-clip-source-path-input"');
    expect(logoInspectorHtml).toContain("/assets/logo_red.png");

    // 4. ロゴだけを青ロゴへ差し替える（前後・音・全体尺は不変）
    const swappedTl = await client.updateCompoundNestedClip?.({
      projectId: project.id,
      compoundId: "cmp_opening",
      trackId: "v2",
      clipId: "clip_logo",
      name: "青ロゴ",
      sourcePath: "/assets/logo_blue.png",
    });
    if (!swappedTl) throw new Error("Expected swapped timeline");
    expect(swappedTl.totalDurationMs).toBe(7000);
    const blueLogo = swappedTl.compoundDefinitions?.cmp_opening?.tracks
      .find((t) => t.id === "v2")
      ?.clips.find((c) => c.id === "clip_logo");
    expect(blueLogo?.sourcePath).toBe("/assets/logo_blue.png");
    expect(blueLogo?.name).toBe("青ロゴ");

    // 5. Undo で元の赤ロゴへ戻り、前後・音・全体尺は変わらない
    await client.undoProject(project.id);
    const undoneTl = await client.getTimeline(project.id);
    expect(undoneTl.totalDurationMs).toBe(7000);
    const redLogoAgain = undoneTl.compoundDefinitions?.cmp_opening?.tracks
      .find((t) => t.id === "v2")
      ?.clips.find((c) => c.id === "clip_logo");
    expect(redLogoAgain?.sourcePath).toBe("/assets/logo_red.png");
    const v1Clips = undoneTl.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1Clips.find((c) => c.id === "clip_before")?.startMs).toBe(0);
    expect(v1Clips.find((c) => c.id === "clip_after")?.startMs).toBe(5000);

    // 6. 展開（分解）しても元の映像カットに人物・場所・衣装の指定が残る
    const decomposed = await client.decomposeCompoundClip?.({
      projectId: project.id,
      trackId: "v1",
      clipId: "cmp_opening",
    });
    if (!decomposed) throw new Error("Expected decomposed result");
    expect(decomposed.restoredClips).toHaveLength(3);
    expect(decomposed.timeline.totalDurationMs).toBe(7000);
    const restoredBg = decomposed.timeline.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === "clip_scene_bg");
    expect(restoredBg?.startMs).toBe(2000);
    expect(restoredBg?.sceneSettingRefs).toEqual({
      characterIds: ["char_hana", "char_ren"],
      locationId: "loc_station_rooftop",
      costumeId: "costume_winter_coat",
    });
  });
});
