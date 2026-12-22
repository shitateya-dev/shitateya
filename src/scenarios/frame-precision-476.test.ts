import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient, createTauriStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import {
  formatTimecode,
  frameIndexForTimeMs,
  stepTimecodeByFrames,
  timeMsForFrameIndex,
} from "../app/timecode";
import type { StudioStateController } from "../app/useStudioState";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import {
  buildTimelineFrameUri,
  resolveVisibleVisualClipsAt,
  resolveVisibleVisualClipsAtFrame,
} from "../features/timeline/playbackEngine";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type {
  commands,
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
  const firstVideoTrack = timeline.tracks.find((t) => t.kind === "video" && t.clips.length > 0);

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
    playheadMs: timeMsForFrameIndex(13, timeline.fps),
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
    exportImage: asyncNoop,
    exportPsd: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    updateClipTransformById: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    setSelectedClipTransition: asyncNoop,
    setClipBlendMode: asyncNoop,
    setClipAdvancedColor: asyncNoop,
    setClipKeyer: asyncNoop,
    setClipMotionTracking: asyncNoop,
    analyzeClipStabilization: asyncNoop,
    analyzeClipMotionTrack: asyncNoop,
    upsertCustomLut: asyncNoop,
    deleteCustomLut: asyncNoop,
    setSubtitleKaraoke: asyncNoop,
    setDefaultKaraokeSubtitle: asyncNoop,
    setTrackVoiceCleanup: asyncNoop,
    setTrackState: asyncNoop,
    setAudioMixPreset: asyncNoop,
    upsertDuckingRule: asyncNoop,
    upsertSubtitleCue: asyncNoop,
    removeSubtitleCue: asyncNoop,
    importSubtitlesSrt: asyncNoop,
    exportSubtitlesSrt: async () => "",
    upsertClipKeyframe: asyncNoop,
    updateClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    addClipEffect: asyncNoop,
    removeClipEffect: asyncNoop,
    addTimelineClip: asyncNoop,
    appendMediaClipsToTimeline: asyncNoop,
    moveTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    splitTimelineClip: asyncNoop,
    splitClipAtPlayhead: asyncNoop,
    removeTimelineClip: asyncNoop,
    removeSelectedTimelineClip: asyncNoop,
    exportVideo: asyncNoop,
    exportVideoVariants: async () => [],
    refreshTimeline: asyncNoop,
    resizeProjectCanvas: asyncNoop,
    renderTimelineFrameVariantPreview: async () => null,
    updateProjectAndTimeline: noop,
    dismissError: noop,
    ...overrides,
  } as StudioStateController;
}

describe("Issue #476: 映像クリップのコマ精度（24/30/60fps・±1コマ・1/2/3コマ・旧作品互換）", () => {
  it("24fps で 0 番から 1 コマずつ進めても丸めドリフトせず、13番から3コマのロゴが 13・14・15 のみ表示され 12・16 は非表示", async () => {
    // 1. 0 番から 16 番まで 1 コマずつ送っても同じコマを繰り返したり飛ばしたりしない
    let playheadMs = 0;
    for (let expectedFrame = 0; expectedFrame <= 16; expectedFrame += 1) {
      expect(frameIndexForTimeMs(playheadMs, 24)).toBe(expectedFrame);
      expect(formatTimecode(playheadMs, 24)).toBe(
        `00:00:00:${String(expectedFrame).padStart(2, "0")}`,
      );
      playheadMs = stepTimecodeByFrames(playheadMs, 1, 24, 10_000);
    }

    // 2. 24fps プロジェクトで 13 番コマから 3 コマだけロゴを配置
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "24fps コマ精度検証",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 24,
        backgroundHex: "#10206e",
      },
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "bg_24",
        name: "背景",
        sourcePath: "/assets/bg.png",
        startMs: 0,
        durationMs: 2000,
        sourceInMs: 0,
        startFrame: 0,
        durationFrames: 48,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    const tl = await client.addTimelineClip({
      projectId: project.id,
      trackId: "v2",
      placementMode: "overlay",
      clip: {
        id: "logo_24",
        name: "ロゴ",
        sourcePath: "/assets/logo.png",
        startMs: 0,
        durationMs: 1,
        sourceInMs: 0,
        startFrame: 13,
        durationFrames: 3,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    const logoClip = tl.tracks.find((t) => t.id === "v2")?.clips.find((c) => c.id === "logo_24");
    expect(logoClip?.startFrame).toBe(13);
    expect(logoClip?.durationFrames).toBe(3);
    expect(logoClip?.startMs).toBe(542);
    expect(logoClip?.durationMs).toBe(125);

    // 3. 12・13・14・15・16 コマすべてで可視判定と renderTimelineFrame が一致
    for (const [frameIdx, shouldShow] of [
      [12, false],
      [13, true],
      [14, true],
      [15, true],
      [16, false],
    ] as const) {
      const frameMs = timeMsForFrameIndex(frameIdx, 24);
      const visByFrame = resolveVisibleVisualClipsAtFrame(tl, frameIdx, frameMs).map(
        (v) => v.clip.id,
      );
      const visByMs = resolveVisibleVisualClipsAt(tl, frameMs).map((v) => v.clip.id);
      const rendered = await client.renderTimelineFrame({
        projectId: project.id,
        timeMs: frameMs,
        frameIndex: frameIdx,
        maxWidth: 960,
      });

      expect(visByFrame.includes("logo_24")).toBe(shouldShow);
      expect(visByMs.includes("logo_24")).toBe(shouldShow);
      expect(rendered.frameIndex).toBe(frameIdx);
      expect(rendered.activeClipIds.includes("logo_24")).toBe(shouldShow);
      expect(rendered.mediaUri).toContain(`frameIndex=${frameIdx}`);
    }
  });

  it("24fps・30fps・60fps のすべてで 1・2・3 コマへの尺変更と ±1 コマ移動の可視区間が完全一致する", async () => {
    const client = createBrowserStudioClient();

    for (const fps of [24, 30, 60] as const) {
      const project = await client.createProject({
        name: `Precision ${fps}fps`,
        canvas: {
          width: 1280,
          height: 720,
          fps,
          backgroundHex: "#141518",
        },
      });

      await client.addTimelineClip({
        projectId: project.id,
        trackId: "v1",
        placementMode: "exact",
        clip: {
          id: `bg_${fps}`,
          name: "背景",
          sourcePath: "/assets/bg.png",
          startMs: 0,
          durationMs: 2000,
          sourceInMs: 0,
          startFrame: 0,
          durationFrames: fps * 2,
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
        placementMode: "overlay",
        clip: {
          id: `logo_${fps}`,
          name: "ロゴ",
          sourcePath: "/assets/logo.png",
          startMs: 0,
          durationMs: 1,
          sourceInMs: 0,
          startFrame: 13,
          durationFrames: 3,
          transform: { ...DEFAULT_CLIP_TRANSFORM },
          adjustment: { ...ZERO_CLIP_ADJUSTMENT },
          transitionIn: null,
          keyframes: [],
          effects: [],
          volumeDb: 0,
          muted: false,
        },
      });

      // 1・2・3 コマへ尺変更
      for (const durFrames of [1, 2, 3] as const) {
        const trimmed = await client.trimTimelineClip({
          projectId: project.id,
          trackId: "v2",
          clipId: `logo_${fps}`,
          startMs: null,
          durationMs: null,
          sourceInMs: null,
          startFrame: 13,
          durationFrames: durFrames,
        });
        for (let f = 12; f <= 13 + durFrames + 1; f += 1) {
          const expected = f >= 13 && f < 13 + durFrames;
          const visibleIds = resolveVisibleVisualClipsAt(trimmed, timeMsForFrameIndex(f, fps)).map(
            (e) => e.clip.id,
          );
          expect(visibleIds.includes(`logo_${fps}`)).toBe(expected);
        }
      }

      // +1 コマ移動 (13 -> 14) → -1 コマ移動 (14 -> 13 -> 12)
      for (const targetStart of [14, 13, 12] as const) {
        const moved = await client.moveTimelineClip({
          projectId: project.id,
          fromTrackId: "v2",
          clipId: `logo_${fps}`,
          toTrackId: "v2",
          targetStartMs: timeMsForFrameIndex(targetStart, fps),
          targetStartFrame: targetStart,
        });
        for (let f = targetStart - 1; f <= targetStart + 3; f += 1) {
          const expected = f >= targetStart && f < targetStart + 3;
          const rendered = await client.renderTimelineFrame({
            projectId: project.id,
            timeMs: timeMsForFrameIndex(f, fps),
            frameIndex: f,
            maxWidth: 640,
          });
          expect(rendered.activeClipIds.includes(`logo_${fps}`)).toBe(expected);
          expect(
            resolveVisibleVisualClipsAtFrame(moved, f).some((e) => e.clip.id === `logo_${fps}`),
          ).toBe(expected);
        }
      }
    }
  });

  it("旧作品（時刻 ms 指定のみ）の映像・音声・字幕タイミングは FPS 変更後も 1ms も動かない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "旧形式プロジェクト互換",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 24,
        backgroundHex: "#141518",
      },
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "legacy_video",
        name: "旧映像",
        sourcePath: "/assets/legacy.png",
        startMs: 542,
        durationMs: 458,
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
      trackId: "a_bgm",
      placementMode: "exact",
      clip: {
        id: "legacy_bgm",
        name: "BGM",
        sourcePath: "/assets/bgm.wav",
        startMs: 123,
        durationMs: 1500,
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
    await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "legacy_sub",
        startMs: 410,
        endMs: 1125,
        text: "旧字幕",
        style: {
          fontFamily: "sans-serif",
          fontSize: 42,
          fontWeight: 700,
          colorHex: "#ffffff",
          outlineColorHex: "#000000",
          outlineWidth: 2,
          backgroundHex: "#000000",
          backgroundOpacity: 0.4,
          position: "bottom",
          offsetX: 0,
          offsetY: 0,
          letterSpacing: 0,
          animation: "none",
        },
      },
    });

    // FPS を 24 -> 60 へ変更しても旧形式クリップと音声・字幕の ms は一切変わらない
    const resized = await client.updateProjectSettings?.({
      projectId: project.id,
      width: 1920,
      height: 1080,
      fps: 60,
    });
    expect(resized).toBeDefined();
    const legacyVideo = resized?.timeline.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === "legacy_video");
    const legacyBgm = resized?.timeline.tracks
      .find((t) => t.id === "a_bgm")
      ?.clips.find((c) => c.id === "legacy_bgm");
    const legacySub = resized?.timeline.tracks
      .find((t) => t.id === "sub_1")
      ?.subtitleCues.find((c) => c.id === "legacy_sub");

    expect(legacyVideo?.startMs).toBe(542);
    expect(legacyVideo?.durationMs).toBe(458);
    expect(legacyVideo?.startFrame).toBeUndefined();
    expect(legacyBgm?.startMs).toBe(123);
    expect(legacyBgm?.durationMs).toBe(1500);
    expect(legacySub?.startMs).toBe(410);
    expect(legacySub?.endMs).toBe(1125);
  });

  it("インスペクタ（映像クリップのみコマ操作 UI 表示・音声は時刻基準）とモニタのコマ番号表示・Tauri IPC 配線が正しい", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "UI コマ精度検証",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 24,
        backgroundHex: "#141518",
      },
    });

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v2",
      placementMode: "overlay",
      clip: {
        id: "logo_ui",
        name: "ロゴ",
        sourcePath: "/assets/logo.png",
        startMs: 0,
        durationMs: 1,
        sourceInMs: 0,
        startFrame: 13,
        durationFrames: 3,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    const tl = await client.addTimelineClip({
      projectId: project.id,
      trackId: "a_bgm",
      placementMode: "exact",
      clip: {
        id: "bgm_ui",
        name: "BGM",
        sourcePath: "/assets/bgm.wav",
        startMs: 250,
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

    // 映像クリップ選択時はコマ位置・表示コマ数 UI（1/2/3 コマ・±1 コマ・表示範囲）が表示される
    const videoStudio = buildMockStudio(project, tl, {
      selectedTrackId: "v2",
      selectedClipId: "logo_ui",
      playheadMs: timeMsForFrameIndex(13, 24),
    });
    const videoInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: videoStudio }),
    );
    expect(videoInspectorHtml).toContain('data-testid="inspector-clip-frame-precision-section"');
    expect(videoInspectorHtml).toContain('data-testid="inspector-clip-start-frame-input"');
    expect(videoInspectorHtml).toContain('data-testid="inspector-clip-duration-frames-input"');
    expect(videoInspectorHtml).toContain('data-testid="inspector-clip-duration-1f"');
    expect(videoInspectorHtml).toContain('data-testid="inspector-clip-duration-2f"');
    expect(videoInspectorHtml).toContain('data-testid="inspector-clip-duration-3f"');
    expect(videoInspectorHtml).toContain("13〜15");
    expect(videoInspectorHtml).toContain("16コマ目で非表示");

    // 音声クリップ選択時はコマ操作 UI を出さず時刻基準表示を保つ
    const audioStudio = buildMockStudio(project, tl, {
      selectedTrackId: "a_bgm",
      selectedClipId: "bgm_ui",
    });
    const audioInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: audioStudio }),
    );
    expect(audioInspectorHtml).not.toContain(
      'data-testid="inspector-clip-frame-precision-section"',
    );

    // モニタのトランスポートバーに現在位置のコマ番号（13 コマ）が表示される
    const monitorHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: videoStudio }),
    );
    expect(monitorHtml).toContain('data-testid="program-monitor-frame-badge"');
    expect(monitorHtml).toContain("13 コマ");

    // frameIndex 付き URI 生成と Tauri IPC 転送を検証
    const frameUri = buildTimelineFrameUri({
      projectId: project.id,
      revision: 3,
      timeMs: 542,
      frameIndex: 13,
      maxWidth: 960,
    });
    expect(frameUri).toContain("frameIndex=13");

    const moveSpy = vi.fn(async () => tl);
    const trimSpy = vi.fn(async () => tl);
    const renderSpy = vi.fn(async () => ({
      projectId: project.id,
      revision: 1,
      timeMs: 542,
      frameIndex: 13,
      width: 960,
      height: 540,
      mimeType: "image/png",
      mediaUri: frameUri,
      byteSize: 100,
      activeClipIds: ["logo_ui"],
    }));
    const tauriClient = createTauriStudioClient({
      moveTimelineClip: moveSpy,
      trimTimelineClip: trimSpy,
      renderTimelineFrame: renderSpy,
    } as unknown as typeof commands);

    await tauriClient.moveTimelineClip({
      projectId: project.id,
      fromTrackId: "v2",
      clipId: "logo_ui",
      toTrackId: "v2",
      targetStartMs: 583,
      targetStartFrame: 14,
    });
    expect(moveSpy).toHaveBeenCalledWith(expect.objectContaining({ targetStartFrame: 14 }));

    await tauriClient.trimTimelineClip({
      projectId: project.id,
      trackId: "v2",
      clipId: "logo_ui",
      startMs: null,
      durationMs: null,
      sourceInMs: null,
      startFrame: 13,
      durationFrames: 2,
    });
    expect(trimSpy).toHaveBeenCalledWith(
      expect.objectContaining({ startFrame: 13, durationFrames: 2 }),
    );

    await tauriClient.renderTimelineFrame({
      projectId: project.id,
      timeMs: 542,
      frameIndex: 13,
      maxWidth: 960,
    });
    expect(renderSpy).toHaveBeenCalledWith(expect.objectContaining({ frameIndex: 13 }));
  });
});
