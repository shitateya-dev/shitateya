import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient, createTauriStudioClient } from "../app/studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  TIMELINE_BLEND_MODE_OPTIONS,
  ZERO_CLIP_ADJUSTMENT,
} from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { KeyframeInspectorTab } from "../features/timeline/KeyframeInspectorTab";
import {
  bezierHandlesToEasingKind,
  easingKindToBezierHandles,
  evaluateKeyframeSeries,
  keyframeCurveStoreActions,
  normalizeKeyframesForProperty,
} from "../features/timeline/keyframeCurveMath";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type {
  commands,
  EasingKindDto,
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
      version: "0.0.14",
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
    setClipBlendMode: asyncNoop,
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

describe("タイムライン重ね合成モード・独自ベジェ＆直接編集・クリップダイヤ移動 (Issue #93)", () => {
  it("シナリオ 1: インスペクタの日本語合成モード切替とタイムライン上のバッジ表示・Tauri IPC 連携が機能する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "光演出重ね合成シナリオ",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#000000" },
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      clip: {
        id: "clip_base_scene",
        name: "メイン映像.mp4",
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
      placementMode: "exact",
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v2",
      clip: {
        id: "clip_light_leak",
        name: "光漏れオーバーレイ.mp4",
        sourcePath: "/mock/flare.mp4",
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
      placementMode: "exact",
    });

    if (!client.setClipBlendMode) {
      throw new Error("Expected browser client to implement setClipBlendMode");
    }

    const screenTimeline = await client.setClipBlendMode({
      projectId: project.id,
      clipId: "clip_light_leak",
      blendMode: "screen",
    });
    const overlayClip = screenTimeline.tracks
      .find((t) => t.id === "v2")
      ?.clips.find((c) => c.id === "clip_light_leak");
    expect(overlayClip?.blendMode).toBe("screen");

    const studio = buildMockStudio(project, screenTimeline, {
      selectedTrackId: "v2",
      selectedClipId: "clip_light_leak",
    });

    // TimelineInspector に日本語 7 種の合成モード選択肢が表示される
    const inspectorHtml = renderToStaticMarkup(createElement(TimelineInspector, { studio }));
    expect(inspectorHtml).toContain('data-testid="inspector-clip-blend-mode-select"');
    expect(inspectorHtml).toContain("合成モード");
    for (const opt of TIMELINE_BLEND_MODE_OPTIONS) {
      expect(inspectorHtml).toContain(opt.label);
    }
    expect(inspectorHtml).toContain(
      '<option value="screen" selected="">スクリーン（光重ね）</option>',
    );

    // MultiTrackTimeline 上に合成モードバッジが表示される
    const timelineHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(timelineHtml).toContain('data-testid="clip-blend-badge-clip_light_leak"');
    expect(timelineHtml).toContain(">スクリーン<");

    // Tauri クライアントが setClipBlendMode コマンドへそのまま転送する
    const setClipBlendModeMock = vi.fn(async () => screenTimeline);
    const tauriClient = createTauriStudioClient({
      setClipBlendMode: setClipBlendModeMock,
    } as unknown as typeof commands);
    if (!tauriClient.setClipBlendMode) {
      throw new Error("Expected Tauri client to implement setClipBlendMode");
    }
    await tauriClient.setClipBlendMode({
      projectId: project.id,
      clipId: "clip_light_leak",
      blendMode: "add",
    });
    expect(setClipBlendModeMock).toHaveBeenCalledWith({
      projectId: project.id,
      clipId: "clip_light_leak",
      blendMode: "add",
    });
  });

  it("シナリオ 2: 登録済み変化点を削除せず updateClipKeyframe で時刻・値・独自 CubicBezier をその場更新し、ストア初期化後も曲線を復元できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "変化点その場編集＆ベジェ永続化",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      clip: {
        id: "clip_anim",
        name: "アニメーション写真.png",
        sourcePath: "/mock/photo.png",
        startMs: 0,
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
      placementMode: "exact",
    });

    await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: "v1",
      clipId: "clip_anim",
      keyframe: {
        id: "kf_zoom_0",
        property: "zoom",
        timeMs: 0,
        value: 1.0,
        easing: "linear",
      },
    });
    await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: "v1",
      clipId: "clip_anim",
      keyframe: {
        id: "kf_zoom_1",
        property: "zoom",
        timeMs: 2000,
        value: 1.8,
        easing: "linear",
      },
    });

    if (!client.updateClipKeyframe) {
      throw new Error("Expected browser client to implement updateClipKeyframe");
    }

    const snapPopEasing: EasingKindDto = bezierHandlesToEasingKind([0.16, 1.0, 0.3, 1.0]);
    expect(snapPopEasing).toEqual({
      cubic_bezier: { x1: 0.16, y1: 1, x2: 0.3, y2: 1 },
    });

    const updatedTl = await client.updateClipKeyframe({
      projectId: project.id,
      trackId: "v1",
      clipId: "clip_anim",
      keyframeId: "kf_zoom_0",
      timeMs: 200,
      value: 1.1,
      easing: snapPopEasing,
    });

    // 存在しない ID への in-place 更新はエラーになる（重複作成しない）
    await expect(
      client.updateClipKeyframe({
        projectId: project.id,
        trackId: "v1",
        clipId: "clip_anim",
        keyframeId: "kf_missing",
        timeMs: 500,
      }),
    ).rejects.toThrow("Keyframe not found");

    const updatedClip: TimelineClipDto_Serialize | undefined = updatedTl.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === "clip_anim");
    expect(updatedClip?.keyframes).toHaveLength(2);
    const kf0 = updatedClip?.keyframes.find((kf) => kf.id === "kf_zoom_0");
    expect(kf0?.timeMs).toBe(200);
    expect(kf0?.value).toBe(1.1);
    expect(kf0?.easing).toEqual(snapPopEasing);
    expect(easingKindToBezierHandles(snapPopEasing)).toEqual([0.16, 1, 0.3, 1]);

    // ローカルのハンドルキャッシュを消しても、永続化された CubicBezier から曲線が復元される
    keyframeCurveStoreActions.reset();
    const restoredNodes = normalizeKeyframesForProperty(updatedClip?.keyframes ?? [], "zoom");
    expect(restoredNodes[0]?.handles).toEqual([0.16, 1, 0.3, 1]);
    const midEval = evaluateKeyframeSeries(restoredNodes, 1100, 1.0);
    // Linear なら 1.45 だが、Snap Pop (0.16, 1.0, 0.3, 1.0) は中間で大きく先行して 1.70 超
    expect(midEval.value).toBeGreaterThan(1.7);

    // KeyframeInspectorTab が登録済みキーフレームの直接編集欄と CubicBezier グラフを描画する
    const tabHtml = renderToStaticMarkup(
      createElement(KeyframeInspectorTab, {
        studio: buildMockStudio(project, updatedTl, {
          selectedTrackId: "v1",
          selectedClipId: "clip_anim",
          playheadMs: 1100,
        }),
        selectedClip: updatedClip ?? null,
      }),
    );
    expect(tabHtml).toContain('data-keyframe-row="kf_zoom_0"');
    // Issue #534: 緩急見出しは途切れやすい英語数式ではなく日本語プリセット名を表示し、制御点入力欄に小数値を表示する
    expect(tabHtml).toContain('data-testid="keyframe-easing-summary"');
    expect(tabHtml).toContain('value="0.16"');
    expect(tabHtml).toContain('value="0.3"');

    // Tauri クライアントも updateClipKeyframe を直接転送する
    const updateKfMock = vi.fn(async () => updatedTl);
    const tauriClient = createTauriStudioClient({
      updateClipKeyframe: updateKfMock,
    } as unknown as typeof commands);
    if (!tauriClient.updateClipKeyframe) {
      throw new Error("Expected Tauri client to implement updateClipKeyframe");
    }
    await tauriClient.updateClipKeyframe({
      projectId: project.id,
      trackId: "v1",
      clipId: "clip_anim",
      keyframeId: "kf_zoom_0",
      timeMs: 350,
      value: 1.2,
      easing: snapPopEasing,
    });
    expect(updateKfMock).toHaveBeenCalledWith({
      projectId: project.id,
      trackId: "v1",
      clipId: "clip_anim",
      keyframeId: "kf_zoom_0",
      timeMs: 350,
      value: 1.2,
      easing: snapPopEasing,
    });
  });

  it("シナリオ 3: MultiTrackTimeline のクリップ上にドラッグ移動可能なキーフレームダイヤが表示され、時刻変更後も位置が更新される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "クリップ上ダイヤ移動シナリオ",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      clip: {
        id: "clip_diamond",
        name: "タイトル演出.mp4",
        sourcePath: "/mock/title.mp4",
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
      placementMode: "exact",
    });

    await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: "v1",
      clipId: "clip_diamond",
      keyframe: {
        id: "kf_d1",
        property: "zoom",
        timeMs: 1000,
        value: 1.0,
        easing: "linear",
      },
    });
    const beforeTl = await client.upsertClipKeyframe({
      projectId: project.id,
      trackId: "v1",
      clipId: "clip_diamond",
      keyframe: {
        id: "kf_d2",
        property: "pan_x",
        timeMs: 3000,
        value: 0.2,
        easing: { cubic_bezier: { x1: 0.16, y1: 1.0, x2: 0.3, y2: 1.0 } },
      },
    });

    const beforeHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: buildMockStudio(project, beforeTl, {
          selectedTrackId: "v1",
          selectedClipId: "clip_diamond",
        }),
      }),
    );

    // クリップ上に操作可能なダイヤボタンが配置され、現在時刻と位置(%)が反映される
    expect(beforeHtml).toContain('data-testid="clip-keyframe-track-clip_diamond"');
    expect(beforeHtml).toContain('data-testid="clip-keyframe-diamond-clip_diamond-kf_d1"');
    expect(beforeHtml).toContain('data-testid="clip-keyframe-diamond-clip_diamond-kf_d2"');
    expect(beforeHtml).toContain('data-keyframe-time-ms="1000"');
    expect(beforeHtml).toContain('data-keyframe-time-ms="3000"');
    expect(beforeHtml).toContain("cursor-ew-resize");
    expect(beforeHtml).toContain("pointer-events-auto");
    expect(beforeHtml).toContain("left:25%");
    expect(beforeHtml).toContain("left:75%");

    // ダイヤを 1000ms -> 2000ms へドラッグ移動した結果を in-place 更新すると left:50% へ移動する
    const afterTl = await client.updateClipKeyframe?.({
      projectId: project.id,
      trackId: "v1",
      clipId: "clip_diamond",
      keyframeId: "kf_d1",
      timeMs: 2000,
    });
    if (!afterTl) {
      throw new Error("Expected updateClipKeyframe to return updated timeline");
    }
    const afterHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: buildMockStudio(project, afterTl, {
          selectedTrackId: "v1",
          selectedClipId: "clip_diamond",
        }),
      }),
    );
    expect(afterHtml).toContain('data-keyframe-time-ms="2000"');
    expect(afterHtml).toContain("left:50%");
  });
});
