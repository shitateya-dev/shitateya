import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { EffectsInspectorTab } from "../features/timeline/EffectsInspectorTab";
import { KeyframeGraphEditor } from "../features/timeline/KeyframeGraphEditor";
import { KeyframeInspectorTab } from "../features/timeline/KeyframeInspectorTab";
import {
  buildKeyframeCurveGeometry,
  createKeyframeGraphViewport,
  evaluateClipBlurRadiusAtPlayhead,
  KEYFRAME_GRAPH_CHANNELS,
  keyframeCurveStoreActions,
  normalizeKeyframesForProperty,
} from "../features/timeline/keyframeCurveMath";
import { evaluateClipTransformAtPlayhead } from "../features/timeline/monitorTransformMath";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineClipDto_Serialize,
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
      version: "0.0.24",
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
    playheadMs: 1500,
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
    updateClipKeyframe: asyncNoop,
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

function makeProductShowcaseClips(): {
  bgClip: TimelineClipDto_Serialize;
  productClip: TimelineClipDto_Serialize;
  legacyClip: TimelineClipDto_Serialize;
} {
  const bgClip: TimelineClipDto_Serialize = {
    id: "clip_bg",
    name: "BackgroundShowcase",
    sourcePath: "/assets/bg.png",
    startMs: 0,
    durationMs: 4000,
    sourceInMs: 0,
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    adjustment: { ...ZERO_CLIP_ADJUSTMENT },
    transitionIn: null,
    keyframes: [
      { id: "kf_b0", property: "blur_radius", timeMs: 0, value: 0, easing: "ease_in_out" },
      { id: "kf_b1", property: "blur_radius", timeMs: 1000, value: 14, easing: "hold" },
      { id: "kf_b2", property: "blur_radius", timeMs: 2000, value: 14, easing: "ease_in_out" },
      { id: "kf_b3", property: "blur_radius", timeMs: 3000, value: 0, easing: "linear" },
    ],
    effects: [
      {
        id: "fx_bg_blur",
        kind: "gaussian_blur",
        enabled: true,
        intensity: 10,
        colorHex: null,
        secondary: null,
      },
    ],
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    muted: false,
    blendMode: "normal",
    startFrame: 0,
    durationFrames: 40,
    sourceInFrame: 0,
  };

  const productClip: TimelineClipDto_Serialize = {
    id: "clip_product",
    name: "ProductHero",
    sourcePath: "/assets/product.png",
    startMs: 0,
    durationMs: 4000,
    sourceInMs: 0,
    transform: { ...DEFAULT_CLIP_TRANSFORM, zoom: 0.45, panX: 0, panY: -0.08 },
    adjustment: { ...ZERO_CLIP_ADJUSTMENT },
    transitionIn: null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    muted: false,
    blendMode: "normal",
    startFrame: 0,
    durationFrames: 40,
    sourceInFrame: 0,
  };

  const legacyClip: TimelineClipDto_Serialize = {
    id: "clip_legacy",
    name: "LegacyConstantBlur",
    sourcePath: "/assets/legacy.png",
    startMs: 0,
    durationMs: 4000,
    sourceInMs: 0,
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    adjustment: { ...ZERO_CLIP_ADJUSTMENT },
    transitionIn: null,
    keyframes: [],
    effects: [
      {
        id: "fx_const_blur",
        kind: "gaussian_blur",
        enabled: true,
        intensity: 12,
        colorHex: null,
        secondary: null,
      },
    ],
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    muted: false,
    blendMode: "normal",
  };

  return { bgClip, productClip, legacyClip };
}

describe("Issue #484: 効果のキーフレーム（背景ぼかし強度の時間変化）利用者シナリオ", () => {
  afterEach(() => {
    keyframeCurveStoreActions.reset();
  });

  it("一続きの背景クリップで 鮮明(0) → ぼかし(14) → 停止保持(14) → 鮮明(0) を評価し、前景・従来一定ぼかしと独立して動作する", () => {
    const { bgClip, productClip, legacyClip } = makeProductShowcaseClips();

    // 開始(0ms) = 0, 中間(500ms) = 7前後, 保持区間(1000..2000ms) = 14固定, 戻し中間(2500ms) = 7前後, 終了(3000ms) = 0
    expect(evaluateClipBlurRadiusAtPlayhead(bgClip, 0)).toBeCloseTo(0, 3);
    const midUp = evaluateClipBlurRadiusAtPlayhead(bgClip, 500);
    expect(midUp).toBeGreaterThan(4.0);
    expect(midUp).toBeLessThan(10.0);
    expect(evaluateClipBlurRadiusAtPlayhead(bgClip, 1000)).toBeCloseTo(14, 3);
    expect(evaluateClipBlurRadiusAtPlayhead(bgClip, 1500)).toBeCloseTo(14, 3);
    expect(evaluateClipBlurRadiusAtPlayhead(bgClip, 1999)).toBeCloseTo(14, 3);
    expect(evaluateClipBlurRadiusAtPlayhead(bgClip, 2000)).toBeCloseTo(14, 3);
    const midDown = evaluateClipBlurRadiusAtPlayhead(bgClip, 2500);
    expect(midDown).toBeGreaterThan(4.0);
    expect(midDown).toBeLessThan(10.0);
    expect(evaluateClipBlurRadiusAtPlayhead(bgClip, 3000)).toBeCloseTo(0, 3);

    // ぼかしの山を +500ms ずらしても前景商品の変形・ぼかしは一切変わらない
    const shiftedBg: TimelineClipDto_Serialize = {
      ...bgClip,
      keyframes: bgClip.keyframes.map((kf) => ({ ...kf, timeMs: kf.timeMs + 500 })),
    };
    expect(evaluateClipBlurRadiusAtPlayhead(shiftedBg, 500)).toBeCloseTo(0, 3);
    expect(evaluateClipBlurRadiusAtPlayhead(shiftedBg, 1500)).toBeCloseTo(14, 3);
    expect(evaluateClipBlurRadiusAtPlayhead(shiftedBg, 2500)).toBeCloseTo(14, 3);
    expect(evaluateClipBlurRadiusAtPlayhead(shiftedBg, 3000)).toBeGreaterThan(4.0);
    expect(evaluateClipBlurRadiusAtPlayhead(shiftedBg, 3500)).toBeCloseTo(0, 3);

    expect(evaluateClipBlurRadiusAtPlayhead(productClip, 1500)).toBe(0);
    expect(evaluateClipTransformAtPlayhead(productClip, 1500)).toEqual(
      evaluateClipTransformAtPlayhead(productClip, 2500),
    );

    // 従来の一定ぼかし（blur_radius キーフレームなし）は全時刻で 12px を維持する
    expect(evaluateClipBlurRadiusAtPlayhead(legacyClip, 0)).toBe(12);
    expect(evaluateClipBlurRadiusAtPlayhead(legacyClip, 1500)).toBe(12);
    expect(evaluateClipBlurRadiusAtPlayhead(legacyClip, 3500)).toBe(12);

    // GaussianBlur 効果チェック OFF 時はキーフレームがあっても 0 へ抑制される
    const disabledBg: TimelineClipDto_Serialize = {
      ...bgClip,
      effects: bgClip.effects.map((fx) => ({ ...fx, enabled: false })),
    };
    expect(evaluateClipBlurRadiusAtPlayhead(disabledBg, 1500)).toBe(0);
  });

  it("KeyframeGraphEditor に「ぼかし強度」チャンネルと停止区間・緩急カーブが表示され、EffectsInspectorTab からも時間変化を操作できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "BlurKeyframesUI",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141820" },
    });
    const timeline = await client.getTimeline(project.id);
    const { bgClip, legacyClip } = makeProductShowcaseClips();
    const v1 = timeline.tracks.find((t) => t.kind === "video");
    if (v1) {
      v1.clips = [bgClip];
    }

    expect(KEYFRAME_GRAPH_CHANNELS.some((ch) => ch.id === "blur_radius")).toBe(true);

    // 1) グラフエディタで blur_radius のカーブ・チャンネル・現在値・停止保持が描画される
    const nodes = normalizeKeyframesForProperty(bgClip.keyframes, "blur_radius");
    const viewport = createKeyframeGraphViewport(nodes, "blur_radius", bgClip.durationMs, 0);
    const geom = buildKeyframeCurveGeometry(nodes, viewport, 24);
    expect(geom.activePath).toContain("M ");
    expect(geom.activePath).toContain("L ");

    const graphHtml = renderToStaticMarkup(
      createElement(KeyframeGraphEditor, {
        clip: bgClip,
        property: "blur_radius",
        playheadLocalMs: 1500,
        fallbackValue: 0,
        selectedKeyframeId: "kf_b1",
        customHandlesById: {},
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe: () => {},
        onUpdateSegmentHandles: () => {},
        onApplySplinePreset: () => {},
        onQuickAddAtPlayhead: () => {},
      }),
    );
    expect(graphHtml).toContain('data-graph-channel="blur_radius"');
    expect(graphHtml).toContain("ぼかし強度");
    expect(graphHtml).toContain("14.00px");

    // 2) KeyframeInspectorTab が initialProperty="blur_radius" でぼかしキーフレーム一覧と停止バッジを表示する
    const studio = buildMockStudio(project, timeline, { playheadMs: 1500 });
    const kfTabHtml = renderToStaticMarkup(
      createElement(KeyframeInspectorTab, {
        studio,
        selectedClip: bgClip,
        initialProperty: "blur_radius",
      }),
    );
    expect(kfTabHtml).toContain("ぼかし強度");
    expect(kfTabHtml).toContain('data-keyframe-row="kf_b1"');
    expect(kfTabHtml).toContain("停止");

    // 3) EffectsInspectorTab でぼかしキーフレーム操作セクション（打つ・グラフ・KF チップ）と従来一定強度表示が切り替わる
    const effectsHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio,
        selectedClip: bgClip,
        onOpenBlurKeyframeGraph: () => {},
      }),
    );
    expect(effectsHtml).toContain('data-testid="effects-blur-keyframes-section"');
    expect(effectsHtml).toContain("KF 4点");
    expect(effectsHtml).toContain("14.0px");
    expect(effectsHtml).toContain('data-testid="effects-blur-add-keyframe"');
    expect(effectsHtml).toContain('data-testid="effects-blur-open-graph"');
    expect(effectsHtml).toContain('data-blur-keyframe-chip="kf_b1"');

    const legacyEffectsHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio,
        selectedClip: legacyClip,
      }),
    );
    expect(legacyEffectsHtml).toContain("一定強度");
  });
});
