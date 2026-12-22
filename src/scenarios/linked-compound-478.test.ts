import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient, type ExtendedStudioClient } from "../app/studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  ZERO_CLIP_ADJUSTMENT,
} from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { CompoundSequenceBar } from "../features/timeline/CompoundSequenceBar";
import {
  compoundSequenceStoreActions,
  detectCompoundCycleError,
  getActiveSequence,
  getCompoundSequenceState,
  getCompoundUsageSummary,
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
      version: "0.0.23",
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
    playheadMs: 1000,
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

describe("Issue #478: 共有参照配置（連動）vs 独立複製（個別編集）・設定版＆衣装例外保持・循環防止", () => {
  beforeEach(() => {
    resetCompoundSequenceState();
    timelineEditingStoreActions.clearClipSelection();
  });

  it("本編冒頭・末尾へ共通告知を共有参照配置し、予告へ独立した写しを配置して1回編集・影響先表示・設定例外保持・循環拒否を検証する", async () => {
    const client = createBrowserStudioClient() as ExtendedStudioClient;
    const project = await client.createProject({
      name: "SeriesEp1Notice478",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#14161b" },
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "clip_notice_bg",
        name: "告知背景",
        sourcePath: "/assets/notice_bg.png",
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
      trackId: "v2",
      placementMode: "exact",
      clip: {
        id: "clip_notice_logo",
        name: "赤ロゴ",
        sourcePath: "/assets/logo_red.png",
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
        id: "clip_main_body",
        name: "本編メイン",
        sourcePath: "/assets/main_body.mp4",
        startMs: 2000,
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

    await client.setClipSceneSettings?.({
      projectId: project.id,
      clipId: "clip_notice_bg",
      sceneSettingRefs: {
        characterIds: ["char_aoi"],
        locationId: "loc_studio",
        costumeId: "costume_standard",
        settingVersion: "ep1-v1",
      },
    });

    const created = await client.createCompoundClip?.({
      projectId: project.id,
      compoundId: "cmp_notice",
      name: "共通告知",
      selections: [
        { trackId: "v1", clipId: "clip_notice_bg" },
        { trackId: "v2", clipId: "clip_notice_logo" },
      ],
    });
    if (!created) throw new Error("Expected createCompoundClip result");

    await client.upsertCompoundNestedSubtitleCue?.({
      projectId: project.id,
      compoundId: "cmp_notice",
      trackId: "sub_1",
      cue: {
        id: "cue_notice",
        startMs: 0,
        endMs: 2000,
        text: "共通告知：今夜20時配信",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });
    await client.setCompoundInstanceMetadata?.({
      projectId: project.id,
      clipId: "cmp_notice",
      meta: { usageLabel: "本編 冒頭", episodeLabel: "第1話 本編" },
    });

    // 1. 本編末尾へ同じ場面を共有参照（連動）として配置
    const linked = await client.placeCompoundClipReference?.({
      projectId: project.id,
      compoundId: "cmp_notice",
      targetTrackId: "v1",
      startMs: 4000,
      clipId: "notice_ending",
      name: "共通告知（末尾）",
      usageLabel: "本編 末尾",
      episodeLabel: "第1話 本編",
    });
    if (!linked) throw new Error("Expected placeCompoundClipReference result");
    expect(linked.compoundId).toBe("cmp_notice");

    // 2. 予告へ独立した写し（個別編集用）を作成し、採用版と衣装例外を付与
    const trailer = await client.duplicateCompoundClipIndependent?.({
      projectId: project.id,
      sourceCompoundId: "cmp_notice",
      sourceClipId: "cmp_notice",
      targetTrackId: "v1",
      startMs: 6000,
      newCompoundId: "cmp_trailer",
      newClipId: "notice_trailer",
      name: "予告専用告知",
      usageLabel: "予告",
      episodeLabel: "第1話 予告",
      sceneSettingRefsOverride: {
        settingVersion: "ep1-trailer-v2",
        costumeOverride: "予告専用ジャケット",
      },
    });
    if (!trailer) throw new Error("Expected duplicateCompoundClipIndependent result");
    expect(trailer.compoundId).toBe("cmp_trailer");

    // 予告側の字幕文言を独自に編集
    await client.upsertCompoundNestedSubtitleCue?.({
      projectId: project.id,
      compoundId: "cmp_trailer",
      trackId: "sub_1",
      cue: {
        id: "cue_notice_cmp_trailer",
        startMs: 0,
        endMs: 2000,
        text: "予告限定：来週公開お楽しみに",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });

    // 3. 共通告知の中身（ロゴ・字幕）を 1 回だけ編集
    await client.updateCompoundNestedClip?.({
      projectId: project.id,
      compoundId: "cmp_notice",
      trackId: "v2",
      clipId: "clip_notice_logo",
      name: "青ロゴ",
      sourcePath: "/assets/logo_blue.png",
    });
    const finalTimeline = await client.upsertCompoundNestedSubtitleCue?.({
      projectId: project.id,
      compoundId: "cmp_notice",
      trackId: "sub_1",
      cue: {
        id: "cue_notice",
        startMs: 0,
        endMs: 2000,
        text: "更新告知：明日21時特別配信",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });
    if (!finalTimeline) throw new Error("Expected finalTimeline");

    // 共有定義は青ロゴ＋更新字幕、独立予告は赤ロゴ＋予告限定字幕＋採用版＆衣装例外を保持
    const sharedLogo = finalTimeline.compoundDefinitions?.cmp_notice?.tracks
      .find((t) => t.id === "v2")
      ?.clips.find((c) => c.id === "clip_notice_logo");
    expect(sharedLogo?.sourcePath).toBe("/assets/logo_blue.png");

    const trailerDef = finalTimeline.compoundDefinitions?.cmp_trailer;
    const trailerLogo = trailerDef?.tracks.find((t) => t.id === "v2")?.clips[0];
    const trailerBg = trailerDef?.tracks.find((t) => t.id === "v1")?.clips[0];
    const trailerSub = trailerDef?.tracks.find((t) => t.id === "sub_1")?.subtitleCues[0];
    expect(trailerLogo?.sourcePath).toBe("/assets/logo_red.png");
    expect(trailerSub?.text).toBe("予告限定：来週公開お楽しみに");
    expect(trailerBg?.sceneSettingRefs?.settingVersion).toBe("ep1-trailer-v2");
    expect(trailerBg?.sceneSettingRefs?.costumeOverride).toBe("予告専用ジャケット");

    // 4. 保存→再読込相当でストアを復元し、使用箇所・影響先・UI 描画を検証
    resetCompoundSequenceState();
    compoundSequenceStoreActions.initFromTimeline(finalTimeline, {
      initialSequenceName: "第1話 本編",
    });
    const activeSeq = getActiveSequence(getCompoundSequenceState());
    const sharedUsage = getCompoundUsageSummary(activeSeq, "cmp_notice");
    expect(sharedUsage?.isShared).toBe(true);
    expect(sharedUsage?.usageCount).toBe(2);
    expect(sharedUsage?.affectedEpisodes).toEqual(["第1話 本編"]);

    const trailerUsage = getCompoundUsageSummary(activeSeq, "cmp_trailer");
    expect(trailerUsage?.isShared).toBe(false);
    expect(trailerUsage?.usageCount).toBe(1);
    expect(trailerUsage?.affectedEpisodes).toEqual(["第1話 予告"]);

    // 親タイムラインで共有告知（冒頭）を選んだ時の Inspector & Bar & Timeline 描画
    const sharedInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, finalTimeline, {
          selectedTrackId: "v1",
          selectedClipId: "cmp_notice",
        }),
      }),
    );
    expect(sharedInspectorHtml).toContain('data-testid="inspector-compound-usage-badge"');
    expect(sharedInspectorHtml).toContain("共有参照（2か所で使用中）");
    expect(sharedInspectorHtml).toContain("第1話 本編 · 本編 冒頭");
    expect(sharedInspectorHtml).toContain("第1話 本編 · 本編 末尾");
    expect(sharedInspectorHtml).not.toContain("第1話 予告");
    expect(sharedInspectorHtml).toContain('data-testid="inspector-place-linked-compound-btn"');
    expect(sharedInspectorHtml).toContain(
      'data-testid="inspector-duplicate-independent-compound-btn"',
    );
    expect(sharedInspectorHtml).toContain('data-testid="inspector-unlink-compound-btn"');

    // 独立した予告を選ぶと「独立場面（1か所のみ）」と採用版・衣装例外バッジが表示される
    const trailerInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, finalTimeline, {
          selectedTrackId: "v1",
          selectedClipId: "notice_trailer",
        }),
      }),
    );
    expect(trailerInspectorHtml).toContain("独立場面（1か所のみ）");
    expect(trailerInspectorHtml).toContain('data-testid="inspector-setting-version-badge"');
    expect(trailerInspectorHtml).toContain("ep1-trailer-v2");
    expect(trailerInspectorHtml).toContain('data-testid="inspector-costume-override-badge"');
    expect(trailerInspectorHtml).toContain("予告専用ジャケット");
    expect(trailerInspectorHtml).not.toContain('data-testid="inspector-unlink-compound-btn"');

    // タイムライン上のブロックにも 連動×2 と 独立 バッジが出る
    const timelineHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: buildMockStudio(project, finalTimeline, {
          selectedTrackId: "v1",
          selectedClipId: "cmp_notice",
        }),
      }),
    );
    expect(timelineHtml).toContain('data-testid="compound-link-badge-cmp_notice"');
    expect(timelineHtml).toContain("連動×2·本編 冒頭");
    expect(timelineHtml).toContain('data-testid="compound-link-badge-notice_ending"');
    expect(timelineHtml).toContain("連動×2·本編 末尾");
    expect(timelineHtml).toContain('data-testid="compound-link-badge-notice_trailer"');
    expect(timelineHtml).toContain("独立·予告");

    // 5. 循環参照（自分自身の中へ戻す）は日本語理由で拒否され、状態が壊れない
    const cycleErr = detectCompoundCycleError(activeSeq, "cmp_notice", "compound://cmp_notice");
    expect(cycleErr).toContain("循環");
    expect(cycleErr).toContain("共通告知");

    await expect(
      client.updateCompoundNestedClip?.({
        projectId: project.id,
        compoundId: "cmp_notice",
        trackId: "v2",
        clipId: "clip_notice_logo",
        sourcePath: "compound://cmp_notice",
      }),
    ).rejects.toThrow(/循環/);

    const afterCycleReject = await client.getTimeline(project.id);
    expect(
      afterCycleReject.compoundDefinitions?.cmp_notice?.tracks
        .find((t) => t.id === "v2")
        ?.clips.find((c) => c.id === "clip_notice_logo")?.sourcePath,
    ).toBe("/assets/logo_blue.png");

    // エラーバナーが CompoundSequenceBar に安全に表示されること
    const barWithErrorHtml = renderToStaticMarkup(
      createElement(CompoundSequenceBar, {
        state: getCompoundSequenceState(),
        selectedProxyClip: { trackId: "v1", clipId: "cmp_notice", compoundId: "cmp_notice" },
        compoundUsageSummary: sharedUsage,
        compoundErrorMessage: cycleErr,
      }),
    );
    expect(barWithErrorHtml).toContain('data-testid="compound-cycle-error-banner"');
    expect(barWithErrorHtml).toContain("循環");

    // 6. 連動解除（Make Unique）で本編末尾だけ独立化しても、冒頭は元定義を保ち末尾は別定義になる
    const unlinked = await client.unlinkCompoundClipInstance?.({
      projectId: project.id,
      trackId: "v1",
      clipId: "notice_ending",
      newName: "末尾専用告知",
    });
    if (!unlinked) throw new Error("Expected unlinkCompoundClipInstance result");
    expect(unlinked.compoundId).not.toBe("cmp_notice");
    const v1AfterUnlink = unlinked.timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(v1AfterUnlink.find((c) => c.id === "cmp_notice")?.compoundClipId).toBe("cmp_notice");
    expect(v1AfterUnlink.find((c) => c.id === "notice_ending")?.compoundClipId).toBe(
      unlinked.compoundId,
    );
  });
});
