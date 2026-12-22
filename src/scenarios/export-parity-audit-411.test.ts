import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { voiceCleanupActions } from "../features/audio/voiceCleanupStore";
import { clipLutActions } from "../features/color/clipLutStore";
import { colorCurvesActions } from "../features/timeline/colorCurvesStore";
import { colorNodeGraphActions } from "../features/timeline/colorNodeGraphStore";
import { filmLookActions } from "../features/timeline/filmLookStore";
import { karaokeSubtitleActions } from "../features/timeline/karaokeSubtitleStore";
import {
  getProEditsState,
  proEditsStoreActions,
  resetProEditsState,
  resolveClipHslQualifier,
} from "../features/timeline/proEditsStore";
import { ExportModal } from "../features/topbar/ExportModal";
import {
  auditExportEffectParity,
  captureCurrentEffectStoreSnapshots,
  EFFECT_EXPORT_BACKEND_SUPPORT,
  type ExportAuditedEffectId,
} from "../features/topbar/exportParityAudit";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildVideoClip(
  id: string,
  overrides: Partial<TimelineClipDto_Serialize> = {},
): TimelineClipDto_Serialize {
  return {
    id,
    name: `Clip ${id}`,
    sourcePath: `/media/${id}.mp4`,
    startMs: 0,
    durationMs: 5000,
    sourceInMs: 0,
    transform: {
      cropX: null,
      cropY: null,
      cropWidth: null,
      cropHeight: null,
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDeg: 0,
      opacity: 1,
    },
    adjustment: {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
    },
    transitionIn: null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    muted: false,
    ...overrides,
  };
}

function buildTimeline(
  projectId: string,
  options: {
    videoClips?: TimelineClipDto_Serialize[];
    withSubtitleCue?: boolean;
  } = {},
): TimelineSnapshotDto_Serialize {
  const videoClips = options.videoClips ?? [buildVideoClip("clip_main")];
  return {
    projectId,
    width: 1920,
    height: 1080,
    fps: 30,
    totalDurationMs: 5000,
    activeMixPreset: "full_mix",
    audibleTrackIds: ["v1", "a_ambient"],
    tracks: [
      {
        id: "v1",
        name: "Video 1",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: videoClips,
        subtitleCues: [],
      },
      {
        id: "sub_1",
        name: "S1 字幕",
        kind: "subtitle",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [],
        subtitleCues: options.withSubtitleCue
          ? [
              {
                id: "cue_1",
                startMs: 500,
                endMs: 3500,
                text: "今夜|この街で|歌おう",
                style: {
                  fontFamily: "Noto Sans JP",
                  fontSize: 42,
                  fontWeight: 700,
                  colorHex: "#ffffff",
                  outlineColorHex: "#000000",
                  outlineWidth: 2,
                  backgroundHex: "#000000",
                  backgroundOpacity: 0.5,
                  position: "bottom",
                  offsetX: 0,
                  offsetY: 0,
                  letterSpacing: 0,
                  animation: "none",
                },
              },
            ]
          : [],
      },
      {
        id: "a_ambient",
        name: "A2 現場音・声",
        kind: "audio_ambient",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [],
        subtitleCues: [],
      },
    ],
    duckingRules: [],
    revision: 1,
  };
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};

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
    selectedTrackId: "v1",
    selectedClipId: "clip_main",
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
  };
}

function resetAllEffectStores(): void {
  filmLookActions.resetAll({ clearStorage: true });
  colorNodeGraphActions.resetAll({ clearStorage: true });
  resetProEditsState({ clearStorage: true });
  clipLutActions.resetClipLutState({ clearStorage: true });
  karaokeSubtitleActions.resetAll({ clearStorage: true });
  colorCurvesActions.resetAll({ clearStorage: true });
  voiceCleanupActions.resetStoreForTests(true);
}

describe("書き出し前の演出反映チェック＆正直ガイド 利用者シナリオ (Issue #411)", () => {
  beforeEach(() => {
    resetAllEffectStores();
  });

  afterEach(() => {
    resetAllEffectStores();
  });

  it("シナリオ 1: 確認画面のみの演出が無いプロジェクトでは警告が出ず、書き出し対応済みの演出だけが緑で確認できる", () => {
    const projectId = "proj_clean_411";
    const backedClip = buildVideoClip("clip_backed", {
      adjustment: {
        exposure: 0.25,
        contrast: 0.15,
        highlights: 0,
        shadows: 0,
        saturation: 0.1,
        temperature: 0,
        tint: 0,
      },
      transitionIn: { kind: "cross_dissolve", durationMs: 500 },
      effects: [
        {
          id: "fx_vig",
          kind: "vignette",
          enabled: true,
          intensity: 0.4,
          colorHex: null,
          secondary: null,
        },
      ],
      keyframes: [{ id: "kf_1", timeMs: 0, property: "opacity", value: 1, easing: "linear" }],
      audioDsp: {
        volumeKeyframes: [],
        eq: { enabled: true, lowGainDb: 2, midGainDb: 0, highGainDb: 1 },
        compressor: {
          enabled: false,
          thresholdDb: null,
          ratio: null,
          attackMs: null,
          releaseMs: null,
          makeupGainDb: null,
        },
        noiseReduction: { enabled: false, strength: null, floorDb: null },
        crossfadeInMs: 0,
        crossfadeOutMs: 0,
      },
    });
    const timeline = buildTimeline(projectId, {
      videoClips: [backedClip],
      withSubtitleCue: true,
    });

    const report = auditExportEffectParity({
      projectId,
      timeline,
      ...captureCurrentEffectStoreSnapshots(),
    });

    expect(report.hasUnexportedEffects).toBe(false);
    expect(report.activePreviewOnlyItems).toEqual([]);
    expect(report.summaryJa).toBe("✅ 使用中の演出はすべて書き出し動画に反映されます");
    expect(report.activeBackedItems.map((item) => item.id)).toEqual([
      "basic_color",
      "vignette_effects",
      "styled_transitions",
      "keyframes_3d",
      "subtitles_standard",
      "clip_audio_dsp_reverb_echo_pan_pitch",
    ]);
  });

  it("シナリオ 2: Issue #411 の 7 演出を有効にすると全て「書き出し反映済」として検出され、未対応の音声クリア化のみがプレビュー専用として検出される", () => {
    const projectId = "proj_all_eight_411";
    const clipId = "clip_main";
    const timeline = buildTimeline(projectId, {
      videoClips: [buildVideoClip(clipId)],
      withSubtitleCue: true,
    });

    // Enable all 7 Rust-backed advanced effects + preview-only voice cleanup
    filmLookActions.applyPreset(projectId, clipId, "cinema_2383");
    colorNodeGraphActions.applyTemplate(projectId, clipId, "cinema_teal_orange");
    proEditsStoreActions.applyHslQualifierPreset(clipId, "skin_protect_grade");
    proEditsStoreActions.applyPowerWindowPreset(clipId, "face_spotlight");
    clipLutActions.selectClipLut(clipId, "teal-orange");
    karaokeSubtitleActions.applyPresetToCue(projectId, "cue_1", "mv_karaoke");
    colorCurvesActions.applyPreset(projectId, clipId, "teal_orange_cinema");
    voiceCleanupActions.applyPreset(projectId, "a_ambient", "interview_indoor");

    const report = auditExportEffectParity({
      projectId,
      timeline,
      ...captureCurrentEffectStoreSnapshots(),
    });

    expect(report.hasUnexportedEffects).toBe(true);
    expect(report.activePreviewOnlyItems.map((i) => i.id)).toEqual(["voice_cleanup"]);
    expect(report.summaryJa).toBe(
      "⚠ 確認画面のみの演出が 1 件あります（書き出し動画には入りません）",
    );

    const backedById = new Map(report.activeBackedItems.map((item) => [item.id, item]));
    const expectedBackedLabels: ReadonlyArray<readonly [ExportAuditedEffectId, string]> = [
      ["film_look", "フィルムルック・ハレーション"],
      ["karaoke_subtitle", "カラオケ字幕ハイライト"],
      ["power_window", "パワーウィンドウ部分色補正"],
      ["hsl_qualifier", "HSL特定色補正"],
      ["color_node_graph", "色調ノード構成"],
      ["cube_lut_powergrade", "3D LUT / PowerGrade"],
      ["color_curves", "色相・彩度・輝度カーブ"],
    ];

    for (const [id, labelJa] of expectedBackedLabels) {
      const item = backedById.get(id);
      expect(item).toBeDefined();
      expect(item?.labelJa).toBe(labelJa);
      expect(item?.backendExportSupported).toBe(true);
      expect(item?.detailJa).toBe("書き出し反映済");
      expect(EFFECT_EXPORT_BACKEND_SUPPORT[id].backendExportSupported).toBe(true);
    }

    const voiceItem = report.activePreviewOnlyItems[0];
    expect(voiceItem?.id).toBe("voice_cleanup");
    expect(voiceItem?.labelJa).toBe("音声クリア化");
    expect(voiceItem?.backendExportSupported).toBe(false);
  });

  it("シナリオ 3: 各演出を OFF・バイパス・リセットすると一覧から即座に消え、能力オーバーライドにも自動追従する", () => {
    const projectId = "proj_toggle_411";
    const clipId = "clip_main";
    const timeline = buildTimeline(projectId, {
      videoClips: [buildVideoClip(clipId)],
      withSubtitleCue: true,
    });

    // Enable all 7 backed effects + 1 preview-only effect
    filmLookActions.applyPreset(projectId, clipId, "cinema_2383");
    colorNodeGraphActions.addSerialNode(projectId, clipId, "追加シリアル", { contrast: 0.2 });
    proEditsStoreActions.applyHslQualifierPreset(clipId, "skin_protect_grade");
    proEditsStoreActions.applyPowerWindowPreset(clipId, "face_spotlight");
    clipLutActions.selectClipLut(clipId, "teal-orange");
    karaokeSubtitleActions.applyPresetToCue(projectId, "cue_1", "mv_karaoke");
    colorCurvesActions.applyPreset(projectId, clipId, "teal_orange_cinema");
    voiceCleanupActions.applyPreset(projectId, "master", "podcast_clarity");

    const initialReport = auditExportEffectParity({
      projectId,
      timeline,
      ...captureCurrentEffectStoreSnapshots(),
    });
    expect(initialReport.activeBackedItems.map((i) => i.id)).toContain("film_look");
    expect(initialReport.activePreviewOnlyItems.map((i) => i.id)).toEqual(["voice_cleanup"]);

    // 1. Toggle OFF / bypass / reset each effect one by one
    filmLookActions.setEnabled(projectId, clipId, false);
    expect(
      auditExportEffectParity({
        projectId,
        timeline,
        ...captureCurrentEffectStoreSnapshots(),
      }).activeBackedItems.map((i) => i.id),
    ).not.toContain("film_look");

    const customNode = colorNodeGraphActions
      .getClipGraph(projectId, clipId)
      .nodes.find((n) => n.kind === "serial_custom");
    expect(customNode).toBeDefined();
    if (!customNode) {
      throw new Error("Expected custom serial node");
    }
    colorNodeGraphActions.setNodeBypass(projectId, clipId, customNode.id, true);
    expect(
      auditExportEffectParity({
        projectId,
        timeline,
        ...captureCurrentEffectStoreSnapshots(),
      }).activeBackedItems.map((i) => i.id),
    ).not.toContain("color_node_graph");

    proEditsStoreActions.setHslQualifier(clipId, {
      ...resolveClipHslQualifier(getProEditsState(), clipId),
      enabled: false,
    });
    proEditsStoreActions.resetPowerWindow(clipId);
    clipLutActions.setClipLutBypass(clipId, true);
    karaokeSubtitleActions.resetCueConfig(projectId, "cue_1");
    colorCurvesActions.setEnabled(projectId, clipId, false);
    voiceCleanupActions.setBypassCompare(projectId, "master", true);

    const afterResetReport = auditExportEffectParity({
      projectId,
      timeline,
      ...captureCurrentEffectStoreSnapshots(),
    });
    expect(afterResetReport.hasUnexportedEffects).toBe(false);
    expect(afterResetReport.activePreviewOnlyItems).toEqual([]);

    // 2. Verify centralized registry override moves VoiceCleanup from preview-only to backed
    voiceCleanupActions.applyPreset(projectId, "master", "podcast_clarity");
    const flippedReport = auditExportEffectParity({
      projectId,
      timeline,
      ...captureCurrentEffectStoreSnapshots(),
      capabilityOverrides: {
        voice_cleanup: { backendExportSupported: true },
      },
    });
    expect(flippedReport.hasUnexportedEffects).toBe(false);
    expect(flippedReport.activeBackedItems.map((item) => item.id)).toContain("voice_cleanup");
  });

  it("シナリオ 4: ExportModal が 7 演出有効時は緑の安心表示を描画し、未対応の音声クリア化あり時のみ琥珀色の警告を描画する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "書き出し反映チェック確認",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 30,
        backgroundHex: "#141518",
      },
    });
    const timeline = buildTimeline(project.id, {
      videoClips: [buildVideoClip("clip_main")],
      withSubtitleCue: true,
    });
    const studio = buildMockStudio(project, timeline);

    // 1. Enable FilmLook + ColorCurves + KaraokeSubtitle -> all backed -> green confirmation badge
    filmLookActions.applyPreset(project.id, "clip_main", "cinema_2383");
    colorCurvesActions.applyPreset(project.id, "clip_main", "teal_orange_cinema");
    karaokeSubtitleActions.applyPresetToCue(project.id, "cue_1", "mv_karaoke");

    const allBackedHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
      }),
    );
    expect(allBackedHtml).toContain('data-testid="export-parity-audit"');
    expect(allBackedHtml).toContain('data-parity-status="all_backed"');
    expect(allBackedHtml).toContain('data-unexported-count="0"');
    expect(allBackedHtml).toContain("書き出し反映チェック");
    expect(allBackedHtml).toContain("使用中の演出はすべて書き出し動画に反映されます");
    expect(allBackedHtml).not.toContain("✅ 使用中の演出はすべて書き出し動画に反映されます");
    expect(allBackedHtml).toContain("フィルムルック・ハレーション");
    expect(allBackedHtml).toContain("カラオケ字幕ハイライト");
    expect(allBackedHtml).toContain("色相・彩度・輝度カーブ");
    expect(allBackedHtml).not.toContain('data-testid="export-parity-preview-only-list"');

    // 2. Enable preview-only voice cleanup -> amber warning box with exact count & name
    voiceCleanupActions.applyPreset(project.id, "a_ambient", "interview_indoor");

    const warningHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
      }),
    );
    expect(warningHtml).toContain('data-testid="export-parity-audit"');
    expect(warningHtml).toContain('data-parity-status="preview_only_warning"');
    expect(warningHtml).toContain('data-unexported-count="1"');
    expect(warningHtml).toContain(
      "確認画面のみの演出が 1 件あります（書き出し動画には入りません）",
    );
    expect(warningHtml).not.toContain("⚠ 確認画面のみの演出が");
    expect(warningHtml).toContain("音声クリア化");
    expect(warningHtml).toContain('data-testid="export-parity-preview-only-list"');
  });
});
