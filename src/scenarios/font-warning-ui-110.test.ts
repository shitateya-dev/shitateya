import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SUBTITLE_STYLE, ZERO_COLOR_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  evaluateFontDiagnosticsFallback,
  type FontResolutionDiagnostic,
} from "../features/inspector/fontDiagnostics";
import { LayerTransformEffectsPanel } from "../features/inspector/LayerTransformEffectsPanel";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { resetTextLayerTypographyStore } from "../features/inspector/textShapeEditorModel";
import { DEFAULT_LAYER_TRANSFORM, photoProActions } from "../features/photo/photoProStore";
import { SubtitleInspectorTab } from "../features/timeline/SubtitleInspectorTab";
import type {
  LayerDto_Serialize,
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildTextLayer(id: string, text: string, fontFamily: string): LayerDto_Serialize {
  return {
    id,
    name: "見出しテキスト",
    kind: "text",
    visible: true,
    opacity: 1,
    blendMode: "normal",
    sourcePath: null,
    adjustment: { ...ZERO_COLOR_ADJUSTMENT },
    locked: false,
    transform: { ...DEFAULT_LAYER_TRANSFORM },
    effects: [],
    textSpec: {
      text,
      fontFamily,
      fontSize: 64,
      colorHex: "#ffffff",
      align: "center",
      lineHeight: 1.2,
      outlineColorHex: "#000000",
      outlineWidth: 2,
    },
  };
}

function buildProject(layers: LayerDto_Serialize[]): ProjectSnapshotDto_Serialize {
  return {
    id: "proj_font_warn_110",
    name: "書体警告テスト作品",
    revision: 1,
    createdAt: "2026-12-21T00:00:00Z",
    updatedAt: "2026-12-21T00:00:00Z",
    filePath: null,
    canvas: {
      width: 1280,
      height: 720,
      fps: 30,
      backgroundHex: "#141518",
    },
    crop: null,
    masterAdjustment: { ...ZERO_COLOR_ADJUSTMENT },
    layers,
    mediaPool: [],
    activeWorkspace: "photo",
    canUndo: false,
    canRedo: false,
    previewUri: "",
  };
}

function buildTimeline(cues: SubtitleCueDto[]): TimelineSnapshotDto_Serialize {
  return {
    projectId: "proj_font_warn_110",
    revision: 1,
    width: 1920,
    height: 1080,
    fps: 30,
    activeMixPreset: "full_mix",
    totalDurationMs: 6000,
    audibleTrackIds: [],
    tracks: [
      {
        id: "v1",
        name: "Video 1",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [],
        subtitleCues: [],
      },
      {
        id: "sub_1",
        name: "字幕 1",
        kind: "subtitle",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [],
        subtitleCues: cues,
      },
    ],
    duckingRules: [],
  };
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize | null,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.9",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: timeline ? "timeline" : "photo",
    density: "desktop",
    viewportWidth: 1280,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    projectFilePath: null,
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
    selectedLayerId: project.layers[0]?.id ?? null,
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
    selectedSubtitleCueId: timeline?.tracks[1]?.subtitleCues[0]?.id ?? null,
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
    ...overrides,
  };
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  resetTextLayerTypographyStore();
});

describe("利用者シナリオ: 書体代替・描画不能文字の事前警告 UI (Issue #110)", () => {
  it("存在しない書体名と描画不能文字を診断すると代替書体と該当文字が日本語で報告され、正常書体・文字では警告が空になる", () => {
    const broken = evaluateFontDiagnosticsFallback(
      "NonExistentShitateyaFont999",
      "見出しテスト\uE001",
    );
    expect(broken.fellBack).toBe(true);
    expect(broken.resolvedFamily).toBe("Noto Sans JP");
    expect(broken.missingGlyphs).toEqual(["\uE001"]);
    expect(broken.warnings.join("\n")).toContain("NonExistentShitateyaFont999");
    expect(broken.warnings.join("\n")).toContain("Noto Sans JP");
    expect(broken.warnings.join("\n")).toContain("U+E001");

    const brokenSerif = evaluateFontDiagnosticsFallback("MissingMincho999", "明朝見出し");
    expect(brokenSerif.fellBack).toBe(true);
    expect(brokenSerif.resolvedFamily).toBe("Noto Serif JP");
    expect(brokenSerif.missingGlyphs).toEqual([]);

    const clean = evaluateFontDiagnosticsFallback("Noto Sans JP", "春の新作コレクション 2026");
    expect(clean.fellBack).toBe(false);
    expect(clean.missingGlyphs).toEqual([]);
    expect(clean.warnings).toEqual([]);
  });

  it("Photo テキストインスペクタで存在しない書体・描画不能文字の警告バナーが表示され、正常値へ直すと消える", () => {
    const badLayer = buildTextLayer(
      "layer_text_bad",
      "サムネ見出し\uE001",
      "NonExistentShitateyaFont999",
    );
    const badProject = buildProject([badLayer]);
    const badStudio = buildMockStudio(badProject, null, { selectedLayerId: badLayer.id });

    // 1. PhotoInspector のデフォルト状態（基本色調表示中）でもテキストレイヤーの警告が即座に視認できる
    const collapsedInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: badStudio }),
    );
    expect(collapsedInspectorHtml).toContain('data-testid="font-warning-banner"');
    expect(collapsedInspectorHtml).toContain('data-font-warning-scope="photo"');
    expect(collapsedInspectorHtml).toContain("NonExistentShitateyaFont999");
    expect(collapsedInspectorHtml).toContain("Noto Sans JP");
    expect(collapsedInspectorHtml).toContain("U+E001");
    expect(collapsedInspectorHtml).toContain("テキスト編集を開く");

    // 2. テキスト編集セクション（LayerTransformEffectsPanel）内でもインライン警告が表示される
    const editorHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, {
        studio: badStudio,
        layer: badLayer,
      }),
    );
    expect(editorHtml).toContain('data-testid="font-warning-banner"');
    expect(editorHtml).toContain('role="alert"');
    expect(editorHtml).toContain("指定書体「NonExistentShitateyaFont999」が見つからないため");
    expect(editorHtml).toContain("描画できない文字が含まれています:");

    // 3. バックエンド診断結果の上書き（実システム書体名）もそのまま表示される
    const nativeDiagnostic: FontResolutionDiagnostic = {
      requestedFamily: "TypoGothicPro",
      resolvedFamily: "Hiragino Sans",
      fellBack: true,
      missingGlyphs: ["\uE001"],
      warnings: [
        "指定書体「TypoGothicPro」が見つからないため「Hiragino Sans」で代替描画されます。",
        "描画できない文字が含まれています: \uE001 (U+E001)",
      ],
    };
    const nativeHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, {
        studio: badStudio,
        layer: badLayer,
        fontDiagnosticOverride: nativeDiagnostic,
      }),
    );
    expect(nativeHtml).toContain("Hiragino Sans");
    expect(nativeHtml).toContain("TypoGothicPro");

    // 4. 正常な書体・通常文字へ修正すると警告バナーが完全に消える
    const cleanLayer = buildTextLayer(
      "layer_text_ok",
      "通常の見出しテスト Hello 123",
      "Noto Sans JP",
    );
    const cleanProject = buildProject([cleanLayer]);
    const cleanStudio = buildMockStudio(cleanProject, null, { selectedLayerId: cleanLayer.id });

    const cleanInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: cleanStudio }),
    );
    const cleanEditorHtml = renderToStaticMarkup(
      createElement(LayerTransformEffectsPanel, {
        studio: cleanStudio,
        layer: cleanLayer,
      }),
    );
    expect(cleanInspectorHtml).not.toContain('data-testid="font-warning-banner"');
    expect(cleanEditorHtml).not.toContain('data-testid="font-warning-banner"');
  });

  it("Timeline 字幕インスペクタで存在しない書体・描画不能文字の警告バナーが表示され、正常値へ直すと消える", () => {
    const badCue: SubtitleCueDto = {
      id: "cue_bad_1",
      startMs: 0,
      endMs: 3000,
      text: "字幕テスト\uE002",
      style: {
        ...DEFAULT_SUBTITLE_STYLE,
        fontFamily: "NonExistentSubtitleFont999",
      },
    };
    const project = buildProject([]);
    const badTimeline = buildTimeline([badCue]);
    const badStudio = buildMockStudio(project, badTimeline, {
      selectedSubtitleCueId: badCue.id,
    });

    const badSubHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio: badStudio }),
    );
    expect(badSubHtml).toContain('data-testid="font-warning-banner"');
    expect(badSubHtml).toContain('data-font-warning-scope="subtitle"');
    expect(badSubHtml).toContain("NonExistentSubtitleFont999");
    expect(badSubHtml).toContain("Noto Sans JP");
    expect(badSubHtml).toContain("U+E002");

    // 正常な書体（Sans / Noto Sans JP）と描画可能な文字へ直すとバナーが消える
    const cleanCue: SubtitleCueDto = {
      id: "cue_ok_1",
      startMs: 0,
      endMs: 3000,
      text: "通常の字幕テキスト Hello 123",
      style: {
        ...DEFAULT_SUBTITLE_STYLE,
        fontFamily: "Noto Sans JP",
      },
    };
    const cleanTimeline = buildTimeline([cleanCue]);
    const cleanStudio = buildMockStudio(project, cleanTimeline, {
      selectedSubtitleCueId: cleanCue.id,
    });

    const cleanSubHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio: cleanStudio }),
    );
    expect(cleanSubHtml).not.toContain('data-testid="font-warning-banner"');
  });
});
