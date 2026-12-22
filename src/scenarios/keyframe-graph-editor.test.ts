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
  detectSplinePresetId,
  evaluateCubicBezierHandles,
  evaluateKeyframeSeries,
  getSplinePresetById,
  graphPointToSvg,
  inferClosestEasingKind,
  type KeyframeCurveNode,
  keyframeCurveStoreActions,
  normalizeKeyframesForProperty,
  resolveSegmentHandles,
  SPLINE_CURVE_PRESETS,
  segmentControlHandlesToSvg,
  svgPointToGraph,
  svgPointToSegmentHandle,
} from "../features/timeline/keyframeCurveMath";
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
      version: "0.0.6",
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

describe("キーフレームグラフエディタ＆直接編集 UI 利用者シナリオ (Issue #93)", () => {
  it("シナリオ 1: スプライン曲線評価 — 6種プリセット（等速 / ゆっくり開始 / ゆっくり終了 / 滑らかS字 / キレのある跳ね / 行き過ぎて戻る）が固有の加減速カーブを描く", () => {
    expect(SPLINE_CURVE_PRESETS.map((p) => p.label)).toEqual([
      "等速",
      "ゆっくり開始",
      "ゆっくり終了",
      "滑らかS字",
      "キレのある跳ね",
      "行き過ぎて戻る",
      "停止（ホールド）",
    ]);

    const linearAt25 = evaluateCubicBezierHandles(getSplinePresetById("linear").handles, 0.25);
    const easeInAt25 = evaluateCubicBezierHandles(getSplinePresetById("ease_in").handles, 0.25);
    const easeOutAt25 = evaluateCubicBezierHandles(getSplinePresetById("ease_out").handles, 0.25);
    const smoothSAt50 = evaluateCubicBezierHandles(getSplinePresetById("smooth_s").handles, 0.5);
    const snapPopAt25 = evaluateCubicBezierHandles(getSplinePresetById("snap_pop").handles, 0.25);
    const overshootAt55 = evaluateCubicBezierHandles(
      getSplinePresetById("overshoot").handles,
      0.55,
    );

    // Linear は等速、Ease In は前半遅く、Ease Out は前半速い
    expect(linearAt25).toBeCloseTo(0.25, 3);
    expect(easeInAt25).toBeLessThan(0.15);
    expect(easeOutAt25).toBeGreaterThan(0.35);
    expect(smoothSAt50).toBeCloseTo(0.5, 2);

    // Snap Pop は「素早く寄ってゆっくり止まる」ため t=0.25 時点で標準 Ease Out より大きく先行する
    expect(snapPopAt25).toBeGreaterThan(easeOutAt25 + 0.15);

    // Overshoot は中間で 1.0 を超えて弾み、t=1.0 で正確に 1.0 へ収束する
    expect(overshootAt55).toBeGreaterThan(1.0);
    expect(evaluateCubicBezierHandles(getSplinePresetById("overshoot").handles, 1)).toBe(1);

    // 3点のズームキーフレーム列を時系列評価し、区間の前後ホールドと中間補間を確認
    const zoomNodes: KeyframeCurveNode[] = [
      {
        id: "kf_z1",
        property: "zoom",
        timeMs: 500,
        value: 1.0,
        easing: "ease_out",
        handles: getSplinePresetById("snap_pop").handles,
      },
      {
        id: "kf_z2",
        property: "zoom",
        timeMs: 2500,
        value: 2.0,
        easing: "ease_out",
        handles: getSplinePresetById("overshoot").handles,
      },
      {
        id: "kf_z3",
        property: "zoom",
        timeMs: 4500,
        value: 1.2,
        easing: "linear",
      },
    ];

    expect(evaluateKeyframeSeries(zoomNodes, 100, 1.0).value).toBe(1.0);
    const midSnap = evaluateKeyframeSeries(zoomNodes, 1000, 1.0);
    // Snap Pop 区間の 25% 地点（1000ms）で既に 1.5x を大きく超えている
    expect(midSnap.value).toBeGreaterThan(1.65);
    expect(midSnap.velocityPerSec).toBeGreaterThan(0);

    // Overshoot 下降区間では終点 1.2x を一度下回るアンダーシュートが観測される
    const midOvershoot = evaluateKeyframeSeries(zoomNodes, 3600, 1.0);
    expect(midOvershoot.value).toBeLessThan(1.2);
    expect(evaluateKeyframeSeries(zoomNodes, 5000, 1.0).value).toBe(1.2);
  });

  it("シナリオ 2: ベジェ制御ハンドル操作＆キーフレームダイヤのドラッグ座標変換で緩急と SVG パスが即座に変化する", () => {
    const nodes: KeyframeCurveNode[] = [
      {
        id: "kf_start",
        property: "zoom",
        timeMs: 0,
        value: 1.0,
        easing: "linear",
        handles: [0.0, 0.0, 1.0, 1.0],
      },
      {
        id: "kf_end",
        property: "zoom",
        timeMs: 2000,
        value: 2.0,
        easing: "linear",
      },
    ];
    const viewport = createKeyframeGraphViewport(nodes, "zoom", 4000, 1.0, 320, 176);

    const beforeEval = evaluateKeyframeSeries(nodes, 500, 1.0);
    const beforePath = buildKeyframeCurveGeometry(nodes, viewport, 24).activePath;
    expect(beforeEval.value).toBeCloseTo(1.25, 2);

    // 開始側ベジェハンドル P1 を左上方向（早い立ち上がり＋オーバーシュート方向）へドラッグ
    const targetSvg = graphPointToSvg(300, 2.35, viewport);
    const draggedHandles = svgPointToSegmentHandle(
      targetSvg.svgX,
      targetSvg.svgY,
      nodes[0],
      nodes[1],
      "out",
      resolveSegmentHandles(nodes[0], nodes[1]),
      viewport,
    );
    expect(draggedHandles[0]).toBeGreaterThan(0.05);
    expect(draggedHandles[0]).toBeLessThan(0.3);
    expect(draggedHandles[1]).toBeGreaterThan(1.1);
    expect(detectSplinePresetId(draggedHandles)).toBe("custom");
    expect(inferClosestEasingKind(draggedHandles)).toBe("ease_out");

    const updatedNodes: KeyframeCurveNode[] = [{ ...nodes[0], handles: draggedHandles }, nodes[1]];
    const afterEval = evaluateKeyframeSeries(updatedNodes, 500, 1.0);
    const afterPath = buildKeyframeCurveGeometry(updatedNodes, viewport, 24).activePath;

    expect(afterEval.value).toBeGreaterThan(beforeEval.value + 0.3);
    expect(afterPath).not.toBe(beforePath);

    // 制御ハンドル SVG 座標が計算でき、ダイヤ点のドラッグがクリップ尺＆プロパティ範囲内にクランプされる
    const handleSvg = segmentControlHandlesToSvg(
      updatedNodes[0],
      updatedNodes[1],
      draggedHandles,
      viewport,
    );
    expect(handleSvg.cp1.svgX).toBeGreaterThan(handleSvg.p0.svgX);
    expect(handleSvg.cp1.svgY).toBeLessThan(handleSvg.p3.svgY);

    const draggedDiamond = svgPointToGraph(viewport.width + 80, -40, viewport, "zoom");
    expect(draggedDiamond.timeMs).toBe(4000);
    expect(draggedDiamond.value).toBeLessThanOrEqual(5);
  });

  it("シナリオ 3: 登録済みキーフレームを削除せずに直接時刻・値・イージングを書き換え、グラフとインスペクタへ反映する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "キーフレーム直接編集検証",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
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
        id: "clip_kf_main",
        name: "メインカット.mp4",
        sourcePath: "/mock/main.mp4",
        startMs: 0,
        durationMs: 4000,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
      placementMode: "append",
    });
    const addedTrack = nextTl.tracks.find((t) => t.id === v1.id);
    const clipId = addedTrack?.clips[0]?.id;
    if (!clipId) {
      throw new Error("clip not created");
    }

    // 2点のズームキーフレームを登録
    nextTl = await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: v1.id,
      clipId,
      keyframe: {
        id: "kf_zoom_start",
        property: "zoom",
        timeMs: 0,
        value: 1.0,
        easing: "linear",
      },
    });
    nextTl = await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: v1.id,
      clipId,
      keyframe: {
        id: "kf_zoom_end",
        property: "zoom",
        timeMs: 2000,
        value: 1.5,
        easing: "ease_in_out",
      },
    });

    // 削除せず同一 ID で時刻・値・イージングを直接上書き編集する
    const snapPreset = getSplinePresetById("snap_pop");
    keyframeCurveStoreActions.setKeyframeHandles(clipId, "kf_zoom_start", snapPreset.handles);
    nextTl = await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: v1.id,
      clipId,
      keyframe: {
        id: "kf_zoom_start",
        property: "zoom",
        timeMs: 400,
        value: 1.1,
        easing: snapPreset.easing,
      },
    });

    const updatedClip: TimelineClipDto_Serialize | undefined = nextTl.tracks
      .find((t) => t.id === v1.id)
      ?.clips.find((c) => c.id === clipId);
    if (!updatedClip) {
      throw new Error("updated clip not found");
    }

    // 登録件数は 2 点のまま維持され、時刻・値・イージングが更新されている
    expect(updatedClip.keyframes).toHaveLength(2);
    const editedKf = updatedClip.keyframes.find((kf) => kf.id === "kf_zoom_start");
    expect(editedKf?.timeMs).toBe(400);
    expect(editedKf?.value).toBe(1.1);
    expect(editedKf?.easing).toBe("ease_out");

    // ストアのカスタムハンドルを反映した曲線ノードで Snap Pop が適用されている
    const clipHandles = keyframeCurveStoreActions.getClipKeyframeHandles(clipId);
    const normalized = normalizeKeyframesForProperty(updatedClip.keyframes, "zoom", clipHandles);
    expect(detectSplinePresetId(resolveSegmentHandles(normalized[0], normalized[1]))).toBe(
      "snap_pop",
    );

    // KeyframeGraphEditor 実描画：6プロパティ切替・SVGカーブ・ダイヤ点・ベジェハンドル・プレイヘッド・6種プリセットが描画される
    const graphHtml = renderToStaticMarkup(
      createElement(KeyframeGraphEditor, {
        clip: updatedClip,
        property: "zoom",
        playheadLocalMs: 1200,
        fallbackValue: 1.0,
        selectedKeyframeId: "kf_zoom_start",
        customHandlesById: clipHandles,
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe: () => {},
        onUpdateSegmentHandles: () => {},
        onApplySplinePreset: () => {},
        onQuickAddAtPlayhead: () => {},
      }),
    );

    expect(graphHtml).toContain('data-testid="keyframe-graph-editor"');
    expect(graphHtml).toContain('data-testid="keyframe-graph-curve"');
    expect(graphHtml).toContain('data-testid="keyframe-graph-playhead"');
    expect(graphHtml).toContain('data-testid="keyframe-bezier-handles"');
    expect(graphHtml).toContain('data-graph-handle="out"');
    expect(graphHtml).toContain('data-graph-handle="in"');
    expect(graphHtml).toContain('data-keyframe-diamond="kf_zoom_start"');
    expect(graphHtml).toContain('data-keyframe-diamond="kf_zoom_end"');
    for (const channelId of ["zoom", "pan_x", "pan_y", "rotation", "opacity", "crop"]) {
      expect(graphHtml).toContain(`data-graph-channel="${channelId}"`);
    }
    for (const preset of SPLINE_CURVE_PRESETS) {
      expect(graphHtml).toContain(`data-spline-preset="${preset.id}"`);
      expect(graphHtml).toContain(preset.label);
    }
    // (Issue #320) スプライン項目タブ・緩急プリセットは純日本語＋折り返し防止で統一
    for (const jpChannel of ["拡大率", "横位置", "縦位置", "回転", "不透明度", "切り抜き"]) {
      expect(graphHtml).toContain(jpChannel);
    }
    expect(graphHtml).toContain("whitespace-nowrap");
    const graphVisibleText = graphHtml.replace(/<[^>]+>/g, " ");
    expect(graphVisibleText).not.toMatch(
      /\b(Zoom|Pos X|Pos Y|Rotation|Opacity|Crop|Linear|Ease In|Ease Out|Smooth S|Snap Pop|Overshoot)\b/,
    );

    // KeyframeInspectorTab 実描画：グラフエディタ統合＋登録済みキーフレームの時刻・値・イージング直接入力欄が表示される
    const studio = buildMockStudio(project, nextTl, {
      selectedTrackId: v1.id,
      selectedClipId: clipId,
      playheadMs: 1200,
    });
    const tabHtml = renderToStaticMarkup(
      createElement(KeyframeInspectorTab, {
        studio,
        selectedClip: updatedClip,
      }),
    );

    expect(tabHtml).toContain('data-testid="keyframe-inspector-tab"');
    expect(tabHtml).toContain('data-testid="keyframe-graph-editor"');
    expect(tabHtml).toContain('data-keyframe-row="kf_zoom_start"');
    expect(tabHtml).toContain('aria-label="キーフレーム kf_zoom_start の時刻 (ms)"');
    expect(tabHtml).toContain('aria-label="キーフレーム kf_zoom_start の値"');
    expect(tabHtml).toContain('aria-label="キーフレーム kf_zoom_start のイージング"');
    expect(tabHtml).toContain('value="400"');
    expect(tabHtml).toContain('value="1.1"');
    const tabVisibleText = tabHtml.replace(/<[^>]+>/g, " ");
    expect(tabVisibleText).not.toMatch(
      /\b(Zoom|Pos X|Pos Y|Rotation|Opacity|Crop|Linear|Ease In|Ease Out|Smooth S|Snap Pop|Overshoot|Custom)\b/,
    );

    // クリップ未選択時は案内メッセージを表示する
    const emptyHtml = renderToStaticMarkup(
      createElement(KeyframeInspectorTab, {
        studio,
        selectedClip: null,
      }),
    );
    expect(emptyHtml).toContain("キーフレームを編集するクリップをタイムラインから選択してください");
  });
});
