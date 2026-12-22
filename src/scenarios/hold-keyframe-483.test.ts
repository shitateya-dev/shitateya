import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { KeyframeGraphEditor } from "../features/timeline/KeyframeGraphEditor";
import { KeyframeInspectorTab } from "../features/timeline/KeyframeInspectorTab";
import {
  buildKeyframeCurveGeometry,
  createKeyframeGraphViewport,
  detectKeyframePresetId,
  detectSegmentPresetId,
  evaluateEasing,
  evaluateKeyframeSeries,
  graphPointToSvg,
  type KeyframeCurveNode,
  keyframeCurveStoreActions,
  normalizeKeyframesForProperty,
} from "../features/timeline/keyframeCurveMath";
import { evaluateClipTransformAtPlayhead } from "../features/timeline/monitorTransformMath";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function timeMsForFrame(frameIndex: number, fps: number): number {
  return Math.round((frameIndex * 1000) / fps);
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
    playheadMs: 250,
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

afterEach(() => {
  keyframeCurveStoreActions.reset();
});

describe("停止補間（Hold Keyframe）グラフエディタ＆インスペクタ利用者シナリオ (Issue #483)", () => {
  it("シナリオ 1: 最初の 12 コマを停止補間で完全固定し、12 番コマで瞬時切替＋後半の滑らかな移動と混在できる", () => {
    const fps = 24;
    const f12 = timeMsForFrame(12, fps); // 500ms
    const f24 = timeMsForFrame(24, fps); // 1000ms

    expect(evaluateEasing("hold", 0)).toBe(0);
    expect(evaluateEasing("hold", 0.5)).toBe(0);
    expect(evaluateEasing("hold", 0.9999)).toBe(0);
    expect(evaluateEasing("hold", 1)).toBe(1);

    const nodes: KeyframeCurveNode[] = [
      { id: "kf_0", property: "pan_x", timeMs: 0, value: -0.25, easing: "hold" },
      { id: "kf_12", property: "pan_x", timeMs: f12, value: 0.1, easing: "ease_in_out" },
      { id: "kf_24", property: "pan_x", timeMs: f24, value: 0.35, easing: "linear" },
    ];

    // 0..11 コマは 1 ピクセル相当もドリフトせず -0.25 に完全固定
    for (let f = 0; f < 12; f += 1) {
      const res = evaluateKeyframeSeries(nodes, timeMsForFrame(f, fps), 0);
      expect(res.value).toBe(-0.25);
      expect(res.velocityPerSec).toBe(0);
    }

    // 12 番コマで瞬時に 0.1 へ切り替わり、後半（13..23）は滑らかに 0.35 へ向かう
    expect(evaluateKeyframeSeries(nodes, f12, 0).value).toBe(0.1);
    const midSecondHalf = evaluateKeyframeSeries(nodes, timeMsForFrame(18, fps), 0);
    expect(midSecondHalf.value).toBeCloseTo(0.225, 2);
    expect(midSecondHalf.velocityPerSec).toBeGreaterThan(0);
    expect(evaluateKeyframeSeries(nodes, f24, 0).value).toBe(0.35);

    // 前半が等速（linear）、後半が停止（hold）でも前半へ停止が逆流しない
    const linearThenHold: KeyframeCurveNode[] = [
      { id: "kf_a", property: "pan_x", timeMs: 0, value: 0.0, easing: "linear" },
      { id: "kf_b", property: "pan_x", timeMs: 500, value: 0.2, easing: "hold" },
      { id: "kf_c", property: "pan_x", timeMs: 1000, value: 0.5, easing: "linear" },
    ];
    expect(evaluateKeyframeSeries(linearThenHold, 250, 0).value).toBeCloseTo(0.1, 3);
    expect(evaluateKeyframeSeries(linearThenHold, 750, 0).value).toBe(0.2);
    expect(evaluateKeyframeSeries(linearThenHold, 1000, 0).value).toBe(0.5);
    expect(detectSegmentPresetId(linearThenHold[0], linearThenHold[1])).toBe("linear");
    expect(detectSegmentPresetId(linearThenHold[1], linearThenHold[2])).toBe("hold");

    // グラフ SVG が停止区間で水平→垂直の直角ステップ線（(0, -0.25) → (500, -0.25) → (500, 0.1)）を描く
    const viewport = createKeyframeGraphViewport(nodes, "pan_x", 1200, 0, 320, 176);
    const geom = buildKeyframeCurveGeometry(nodes, viewport, 24);
    const pStart = graphPointToSvg(0, -0.25, viewport);
    const pCorner = graphPointToSvg(f12, -0.25, viewport);
    const pJump = graphPointToSvg(f12, 0.1, viewport);

    expect(geom.samples[0].svgX).toBeCloseTo(pStart.svgX, 2);
    expect(geom.samples[0].svgY).toBeCloseTo(pStart.svgY, 2);
    expect(geom.samples[1].svgX).toBeCloseTo(pCorner.svgX, 2);
    expect(geom.samples[1].svgY).toBeCloseTo(pCorner.svgY, 2);
    expect(geom.samples[2].svgX).toBeCloseTo(pJump.svgX, 2);
    expect(geom.samples[2].svgY).toBeCloseTo(pJump.svgY, 2);
    // 後半セグメントは滑らかな複数サンプル点へ続く
    expect(geom.samples.length).toBeGreaterThan(10);
  });

  it("シナリオ 2: グラフエディタとインスペクタで「停止（ホールド）」を選択・±1 コマ移動し、モニタ評価と UI が一致する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "停止補間UIシナリオ",
      canvas: { width: 1920, height: 1080, fps: 24, backgroundHex: "#101216" },
    });
    const timeline = await client.getTimeline(project.id);
    const v1 = timeline.tracks.find((track) => track.kind === "video");
    if (!v1) {
      throw new Error("video track not found");
    }

    let nextTl = await client.addTimelineClip({
      projectId: project.id,
      trackId: v1.id,
      clip: {
        id: "clip_hold_ui",
        name: "見出しカード.png",
        sourcePath: "/mock/title.png",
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
      placementMode: "exact",
    });

    const f12 = timeMsForFrame(12, 24);
    const f13 = timeMsForFrame(13, 24);
    const f24 = timeMsForFrame(24, 24);

    nextTl = await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: v1.id,
      clipId: "clip_hold_ui",
      keyframe: { id: "kf_hold_0", property: "pan_x", timeMs: 0, value: -0.25, easing: "hold" },
    });
    nextTl = await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: v1.id,
      clipId: "clip_hold_ui",
      keyframe: {
        id: "kf_switch_12",
        property: "pan_x",
        timeMs: f12,
        value: 0.25,
        easing: "ease_in_out",
      },
    });
    nextTl = await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: v1.id,
      clipId: "clip_hold_ui",
      keyframe: {
        id: "kf_smooth_24",
        property: "pan_x",
        timeMs: f24,
        value: 0.45,
        easing: "linear",
      },
    });

    const clipBeforeShift = nextTl.tracks
      .find((t) => t.id === v1.id)
      ?.clips.find((c) => c.id === "clip_hold_ui");
    if (!clipBeforeShift) throw new Error("clip not found");

    // プレビューモニタ評価（evaluateClipTransformAtPlayhead）でも 11 コマまでは -0.25、12 コマで +0.25
    expect(evaluateClipTransformAtPlayhead(clipBeforeShift, timeMsForFrame(11, 24)).panX).toBe(
      -0.25,
    );
    expect(evaluateClipTransformAtPlayhead(clipBeforeShift, f12).panX).toBe(0.25);

    // +1 コマ（13 番コマ）へ移動すると 12 番コマは -0.25 のまま、13 番コマで +0.25 へ切り替わる
    if (!client.updateClipKeyframe) {
      throw new Error("Expected browser client to implement updateClipKeyframe");
    }
    nextTl = await client.updateClipKeyframe({
      projectId: project.id,
      trackId: v1.id,
      clipId: "clip_hold_ui",
      keyframeId: "kf_switch_12",
      timeMs: f13,
      value: null,
      easing: null,
    });
    const shiftedClip: TimelineClipDto_Serialize | undefined = nextTl.tracks
      .find((t) => t.id === v1.id)
      ?.clips.find((c) => c.id === "clip_hold_ui");
    if (!shiftedClip) throw new Error("shifted clip not found");

    expect(evaluateClipTransformAtPlayhead(shiftedClip, f12).panX).toBe(-0.25);
    expect(evaluateClipTransformAtPlayhead(shiftedClip, f13).panX).toBe(0.25);

    // プリセット検出とグラフ描画（停止区間選択時はベジェハンドルを隠し、直角ステップ状態を表示）
    const holdKf = shiftedClip.keyframes.find((k) => k.id === "kf_hold_0");
    expect(holdKf && detectKeyframePresetId(holdKf)).toBe("hold");
    const normalized = normalizeKeyframesForProperty(shiftedClip.keyframes, "pan_x");
    expect(detectSegmentPresetId(normalized[0], normalized[1])).toBe("hold");
    expect(detectSegmentPresetId(normalized[1], normalized[2])).toBe("smooth_s");

    const holdGraphHtml = renderToStaticMarkup(
      createElement(KeyframeGraphEditor, {
        clip: shiftedClip,
        property: "pan_x",
        playheadLocalMs: f12,
        fallbackValue: 0,
        selectedKeyframeId: "kf_hold_0",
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

    expect(holdGraphHtml).toContain('data-spline-preset="hold"');
    expect(holdGraphHtml).toContain("停止（ホールド）");
    expect(holdGraphHtml).toContain('data-keyframe-hold="true"');
    expect(holdGraphHtml).toContain('data-testid="keyframe-hold-segment-indicator"');
    expect(holdGraphHtml).toContain('data-testid="keyframe-hold-status"');
    expect(holdGraphHtml).not.toContain('data-testid="keyframe-bezier-handles"');
    expect(holdGraphHtml).toContain("段階切替（停止補間）");

    // 後半の滑らか区間（kf_switch_12）を選択すると、同じクリップでもベジェハンドルが有効に戻る
    const smoothGraphHtml = renderToStaticMarkup(
      createElement(KeyframeGraphEditor, {
        clip: shiftedClip,
        property: "pan_x",
        playheadLocalMs: timeMsForFrame(18, 24),
        fallbackValue: 0,
        selectedKeyframeId: "kf_switch_12",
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
    expect(smoothGraphHtml).toContain('data-testid="keyframe-bezier-handles"');

    // インスペクタ全体描画でも停止バッジと純日本語 UI を保つ
    const studio = buildMockStudio(project, nextTl, {
      selectedTrackId: v1.id,
      selectedClipId: "clip_hold_ui",
      playheadMs: f12,
    });
    const tabHtml = renderToStaticMarkup(
      createElement(KeyframeInspectorTab, {
        studio,
        selectedClip: shiftedClip,
      }),
    );
    expect(tabHtml).toContain("停止（ホールド）");
    expect(tabHtml).toContain('data-keyframe-row="kf_hold_0"');
    const tabVisibleText = tabHtml.replace(/<[^>]+>/g, " ");
    expect(tabVisibleText).not.toMatch(
      /\b(Zoom|Pos X|Pos Y|Rotation|Opacity|Crop|Linear|Ease In|Ease Out|Smooth S|Snap Pop|Overshoot|Custom|Hold)\b/,
    );
  });
});
