import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ExportModal } from "../features/topbar/ExportModal";
import {
  buildMultiAspectVariantTargets,
  buildVariantPreviewFilename,
  DEFAULT_MULTI_ASPECT_PRESET_IDS,
  formatVariantFileSize,
  VIDEO_MULTI_ASPECT_PRESETS,
  VIDEO_REFRAME_MODE_OPTIONS,
} from "../features/topbar/videoMultiAspectPlan";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function createMinimalStudioForExportModal(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.21",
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
    exportModalOpen: true,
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
    exportTimelineVideoVariants: async () => [],
  };
}

describe("複数縦横比・非破壊リフレーム一括動画書き出し 利用者シナリオ (Issue #459)", () => {
  it("シナリオ 1: 標準 4 縦横比プリセットとファイル名生成・ターゲット構築が一貫している", () => {
    expect(VIDEO_MULTI_ASPECT_PRESETS.map((p) => p.id)).toEqual([
      "youtube_16_9",
      "shorts_9_16",
      "sns_square_1_1",
      "instagram_feed_4_5",
    ]);
    expect(VIDEO_REFRAME_MODE_OPTIONS.map((o) => o.id)).toEqual([
      "blur_fill",
      "cover_crop",
      "contain_letterbox",
    ]);
    expect(DEFAULT_MULTI_ASPECT_PRESET_IDS).toEqual([
      "youtube_16_9",
      "shorts_9_16",
      "sns_square_1_1",
    ]);

    expect(buildVariantPreviewFilename("my-video.mp4", "16x9")).toBe("my-video_16x9.mp4");
    expect(buildVariantPreviewFilename("my-video", "9x16")).toBe("my-video_9x16.mp4");
    expect(buildVariantPreviewFilename("製品紹介 / 最終版", "1x1")).toBe(
      "製品紹介 _ 最終版_1x1.mp4",
    );
    expect(formatVariantFileSize(935_376)).toBe("913 KB");
    expect(formatVariantFileSize(2_621_440)).toBe("2.5 MB");
    expect(formatVariantFileSize(null)).toBe("0 B");

    const targets = buildMultiAspectVariantTargets(
      ["youtube_16_9", "shorts_9_16", "instagram_feed_4_5"],
      "blur_fill",
      true,
    );
    expect(targets).toHaveLength(3);
    expect(targets[1]).toEqual({
      id: "shorts_9_16",
      label: "ショート / リール / TikTok (1080×1920 · 9:16)",
      width: 1080,
      height: 1920,
      reframeMode: "blur_fill",
      outputSuffix: "9x16",
      subtitleSafeReflow: true,
    });
  });

  it("シナリオ 2: 横長 16:9 タイムラインから 3 比率を一括書き出ししても元作品の解像度・字幕・リビジョンは一切壊れない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "YouTube マスタ作品",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 30,
        backgroundHex: "#141518",
      },
    });
    await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "sub_main",
        startMs: 0,
        endMs: 2000,
        text: "横長マスタから縦長ショート動画へ自動リフレーム書き出し",
        style: {
          fontFamily: "Sans",
          fontSize: 56,
          fontWeight: 700,
          colorHex: "#ffffff",
          outlineColorHex: "#000000",
          outlineWidth: 3,
          backgroundHex: "#000000",
          backgroundOpacity: 0.72,
          position: "bottom",
          offsetX: 0,
          offsetY: 0,
          letterSpacing: 0,
          animation: "none",
        },
      },
    });

    const timelineBefore = await client.getTimeline(project.id);
    const progressPercents: number[] = [];
    const unlisten = await client.subscribeExportProgress?.((ev) => {
      progressPercents.push(ev.percent);
    });

    const variants = buildMultiAspectVariantTargets(
      ["youtube_16_9", "shorts_9_16", "sns_square_1_1"],
      "blur_fill",
      true,
    );
    const results = await client.exportTimelineVideoVariants?.({
      projectId: project.id,
      outputDir: "/exports/campaign",
      baseName: "my-video",
      fps: 30,
      mixPreset: "full_mix",
      includeSubtitles: true,
      variants,
    });
    unlisten?.();

    expect(results).toHaveLength(3);
    expect(results?.map((r) => `${r.width}x${r.height}`)).toEqual([
      "1920x1080",
      "1080x1920",
      "1080x1080",
    ]);
    expect(results?.map((r) => r.outputPath)).toEqual([
      "/exports/campaign/my-video_16x9.mp4",
      "/exports/campaign/my-video_9x16.mp4",
      "/exports/campaign/my-video_1x1.mp4",
    ]);
    expect(results?.every((r) => (r.fileSizeBytes ?? 0) > 0)).toBe(true);
    expect(progressPercents[progressPercents.length - 1]).toBe(100);

    // Non-destructive verification: stored master timeline must be completely unchanged.
    const timelineAfter = await client.getTimeline(project.id);
    expect(timelineAfter.width).toBe(1920);
    expect(timelineAfter.height).toBe(1080);
    expect(timelineAfter.revision).toBe(timelineBefore.revision);
    const subTrackAfter = timelineAfter.tracks.find((t) => t.id === "sub_1");
    expect(subTrackAfter?.subtitleCues[0]?.style.fontSize).toBe(56);
    expect(subTrackAfter?.subtitleCues[0]?.text).toBe(
      "横長マスタから縦長ショート動画へ自動リフレーム書き出し",
    );

    // Empty variant list must reject cleanly.
    await expect(
      client.exportTimelineVideoVariants?.({
        projectId: project.id,
        outputDir: "/exports/campaign",
        baseName: "my-video",
        fps: 30,
        mixPreset: "full_mix",
        includeSubtitles: true,
        variants: [],
      }),
    ).rejects.toThrow();
  });

  it("シナリオ 3: ExportModal の動画タブに折りたたみ式の複数縦横比一括書き出しセクションが表示される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "UI 確認プロジェクト",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);
    const studio = createMinimalStudioForExportModal(project, timeline);

    const html = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
      }),
    );

    expect(html).toContain('data-testid="video-multiaspect-section"');
    expect(html).toContain('data-testid="video-multiaspect-toggle"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("複数縦横比へ一括書き出し（ショート・SNS展開）");
    expect(html).toContain("16:9 / 9:16 / 1:1 / 4:5");
  });
});
