import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  applyClipSpeedRampToTimeline,
  clipSpeedRampActions,
  computeClipPlayheadOffsetMs,
  computeTimelinePlayheadForSourceOffset,
} from "../features/timeline/clipSpeedRampStore";
import { createSpeedRampPanelActions } from "../features/timeline/SpeedRampPanel";
import {
  computeRetimedDurationMs,
  createDefaultSpeedRampConfig,
  formatDurationSeconds,
  type SpeedRampConfig,
} from "../features/timeline/speedRampCurve";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type {
  EffectSpecDto_Deserialize,
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize | null,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const firstVideoTrack = timeline?.tracks.find((t) => t.kind === "video" && t.clips.length > 0);

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.10",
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
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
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

async function createTwoClipTimelineFixture() {
  const client = createBrowserStudioClient();
  const baseProject = await client.createProject({
    name: "Speed_Ramp_Wire_Project",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const added = await client.addMediaAssets({
    projectId: baseProject.id,
    paths: ["/media/mv_chorus_jump.mp4", "/media/product_reveal_spin.mp4"],
  });
  const timeline = await client.appendMediaClips({
    projectId: baseProject.id,
    trackId: "v1",
    items: added.addedAssets.map((asset, index) => ({
      assetId: asset.id,
      name: asset.name,
      durationMs: index === 0 ? 5000 : 4000,
    })),
  });
  const v1Track = timeline.tracks.find((t) => t.id === "v1");
  const clipA = v1Track?.clips[0];
  const clipB = v1Track?.clips[1];
  if (!clipA || !clipB) {
    throw new Error("Expected two video clips in v1 track");
  }
  return { client, project: added.project, timeline, clipA, clipB };
}

afterEach(() => {
  clipSpeedRampActions.resetAll();
});

describe("Issue #166 Part 2: TimelineInspector への SpeedRampPanel ライブ統合シナリオ", () => {
  it("シナリオ 1: TimelineInspector でクリップを選択すると、速度調整パネルは既定で折りたたまれ色調補正へ即到達でき、展開時は元尺と再生位置オフセットを正確に表示する (Issue #389)", async () => {
    const { project, timeline, clipA, clipB } = await createTwoClipTimelineFixture();

    // 0. 既定ではスピードランプは折りたたまれ、色調補正が初期視界へ収まる構成
    const studioA = buildMockStudio(project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
      playheadMs: 1750,
    });
    const defaultHtml = renderToStaticMarkup(createElement(TimelineInspector, { studio: studioA }));
    expect(defaultHtml).toContain('data-testid="clip-speed-ramp-section"');
    expect(defaultHtml).toMatch(/data-testid="clip-speed-ramp-toggle"[^>]*aria-expanded="false"/);
    expect(defaultHtml).not.toContain('data-testid="speed-ramp-panel"');
    expect(defaultHtml).toContain("クリップ色調補正");

    // 1. 展開時: クリップ A (0ms..5000ms) を選択、プレイヘッド 1750ms -> 元尺 5.00s / 再生位置 1.75s
    const htmlA = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: studioA, initialSpeedRampOpen: true }),
    );

    expect(htmlA).toContain('data-testid="clip-speed-ramp-section"');
    expect(htmlA).toContain('data-testid="clip-speed-ramp-toggle"');
    expect(htmlA).toContain('data-testid="speed-ramp-panel"');
    expect(htmlA).toContain(`data-clip-id="${clipA.id}"`);
    expect(htmlA).toContain(`対象クリップ: ${clipA.name}`);
    expect(htmlA).toContain("5.00s");
    expect(htmlA).toContain("1.75s");
    expect(htmlA).toContain('data-testid="speed-ramp-apply"');
    // タブヘッダは既存の 6 タブ構成を増やさずに維持する
    expect((htmlA.match(/role="tab"/g) ?? []).length).toBe(6);

    // 2. クリップ B (5000ms..9000ms) を選択、プレイヘッド 6250ms -> 元尺 4.00s / クリップ内オフセット 1.25s
    const studioB = buildMockStudio(project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: clipB.id,
      playheadMs: 6250,
    });
    const htmlB = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: studioB, initialSpeedRampOpen: true }),
    );

    expect(htmlB).toContain(`data-clip-id="${clipB.id}"`);
    expect(htmlB).toContain(`対象クリップ: ${clipB.name}`);
    expect(htmlB).toContain("4.00s");
    expect(htmlB).toContain("1.25s");

    // プレイヘッドがクリップ範囲外の場合は [0, sourceDurationMs] にクランプされる
    const stateB = clipSpeedRampActions.getClipState(clipB.id, clipB.durationMs);
    expect(computeClipPlayheadOffsetMs(clipB, 1000, stateB)).toBe(0);
    expect(computeClipPlayheadOffsetMs(clipB, 12000, stateB)).toBe(4000);

    // 3. クリップ未選択時に展開した場合はパネルを出さずに案内文を表示する
    const emptyStudio = buildMockStudio(project, timeline, {
      selectedTrackId: null,
      selectedClipId: null,
    });
    const emptyHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: emptyStudio, initialSpeedRampOpen: true }),
    );
    expect(emptyHtml).toContain('data-testid="clip-speed-ramp-empty"');
    expect(emptyHtml).toContain(
      "スピードランプを設定するクリップをタイムラインから選択してください。",
    );
    expect(emptyHtml).not.toContain('data-testid="speed-ramp-panel"');
  });

  it("シナリオ 2: プリセット適用・フリーズフレーム挿入・逆再生トグル・補間方式の変更がクリップごとに独立永続化され、クリップ切替後も実再生長さ表示が正しく復元される", async () => {
    const { project, timeline, clipA, clipB } = await createTwoClipTimelineFixture();

    // クリップ A: 「早送り→等速」プリセット + 2500ms 位置に 1000ms フリーズ挿入 + オプティカルフロー
    clipSpeedRampActions.applyPreset(clipA.id, "montage-jump-in", clipA.durationMs);
    clipSpeedRampActions.insertFreezeFrame(clipA.id, 2500, 1000, clipA.durationMs);
    clipSpeedRampActions.setInterpolation(clipA.id, "optical_flow", clipA.durationMs);

    const stateA = clipSpeedRampActions.getClipState(clipA.id, clipA.durationMs);
    const expectedRetimedA = computeRetimedDurationMs(stateA.config, clipA.durationMs);
    expect(stateA.config.points).toHaveLength(3);
    expect(stateA.config.freezes).toHaveLength(1);
    expect(stateA.config.interpolation).toBe("optical_flow");
    expect(stateA.config.reverse).toBe(false);

    // クリップ B へ切替: 逆再生 ON + ピッチ維持 OFF + フレームブレンド + 独自速度カーブ
    clipSpeedRampActions.setClipConfig(
      clipB.id,
      {
        ...createDefaultSpeedRampConfig(),
        points: [
          { id: "sp_b0", sourceTimeMs: 0, speed: 1.0, ease: "smooth" },
          { id: "sp_b1", sourceTimeMs: 2000, speed: 0.5, ease: "smooth" },
          { id: "sp_b2", sourceTimeMs: 4000, speed: 1.0, ease: "smooth" },
        ],
      },
      clipB.durationMs,
    );
    clipSpeedRampActions.toggleReverse(clipB.id, clipB.durationMs);
    clipSpeedRampActions.togglePreservePitch(clipB.id, clipB.durationMs);
    clipSpeedRampActions.setInterpolation(clipB.id, "frame_blend", clipB.durationMs);

    const stateB = clipSpeedRampActions.getClipState(clipB.id, clipB.durationMs);
    const expectedRetimedB = computeRetimedDurationMs(stateB.config, clipB.durationMs);
    expect(expectedRetimedB).toBeGreaterThan(clipB.durationMs);

    // クリップ B 表示時: クリップ B の逆再生・ピッチ OFF・フレームブレンド・変化後再生長が描画され A が混ざらない
    const htmlB = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, timeline, {
          selectedTrackId: "v1",
          selectedClipId: clipB.id,
          playheadMs: 7000,
        }),
        initialSpeedRampOpen: true,
      }),
    );
    expect(htmlB).toContain(`data-clip-id="${clipB.id}"`);
    expect(htmlB).toContain(formatDurationSeconds(expectedRetimedB));
    expect(htmlB).toContain('data-testid="speed-ramp-reverse-toggle" aria-pressed="true"');
    expect(htmlB).toContain('data-testid="speed-ramp-pitch-toggle" aria-pressed="false"');
    expect(htmlB).toContain('data-interpolation-mode="frame_blend" aria-pressed="true"');
    expect(htmlB).not.toContain('data-testid="speed-ramp-freezes-list"');

    // クリップ A へ戻すと、プリセット・フリーズ帯・オプティカルフロー・変化後再生長がそのまま復元される
    const htmlARestored = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, timeline, {
          selectedTrackId: "v1",
          selectedClipId: clipA.id,
          playheadMs: 2500,
        }),
        initialSpeedRampOpen: true,
      }),
    );
    expect(htmlARestored).toContain(`data-clip-id="${clipA.id}"`);
    expect(htmlARestored).toContain(formatDurationSeconds(expectedRetimedA));
    expect(htmlARestored).toContain('data-testid="speed-ramp-reverse-toggle" aria-pressed="false"');
    expect(htmlARestored).toContain('data-interpolation-mode="optical_flow" aria-pressed="true"');
    expect(htmlARestored).toContain('data-testid="speed-ramp-freezes-list"');
    expect(htmlARestored).toContain('data-speed-point-id="sp_montage_0"');
    expect(htmlARestored).toContain("未適用（編集内容を保持中）");
  });

  it("シナリオ 3: リタイム適用ボタンでタイムライン更新ハンドラ（クリップ尺更新・実効速度エフェクト反映）がエラーなく呼ばれ、再編集・リセット適用まで破綻なく連動する", async () => {
    const {
      client,
      project,
      timeline: initialTimeline,
      clipA,
      clipB,
    } = await createTwoClipTimelineFixture();
    let liveTimeline = initialTimeline;

    const trimCalls: Array<{
      trackId: string;
      clipId: string;
      patch: { startMs?: number | null; durationMs?: number | null; sourceInMs?: number | null };
    }> = [];
    const addedEffects: EffectSpecDto_Deserialize[] = [];
    const removedEffectIds: string[] = [];

    const trimTimelineClipSpy = vi.fn(
      async (
        trackId: string,
        clipId: string,
        patch: { startMs?: number | null; durationMs?: number | null; sourceInMs?: number | null },
      ) => {
        trimCalls.push({ trackId, clipId, patch });
        liveTimeline = await client.trimTimelineClip({
          projectId: project.id,
          trackId,
          clipId,
          startMs: patch.startMs ?? null,
          durationMs: patch.durationMs ?? null,
          sourceInMs: patch.sourceInMs ?? null,
        });
      },
    );

    const addClipEffectSpy = vi.fn(async (effect: EffectSpecDto_Deserialize) => {
      addedEffects.push(effect);
      liveTimeline = await client.addClipEffect({
        projectId: project.id,
        trackId: "v1",
        clipId: clipA.id,
        effect,
      });
    });

    const removeClipEffectSpy = vi.fn(async (effectId: string) => {
      removedEffectIds.push(effectId);
      liveTimeline = await client.removeClipEffect({
        projectId: project.id,
        trackId: "v1",
        clipId: clipA.id,
        effectId,
      });
    });

    const studio = buildMockStudio(project, liveTimeline, {
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
      playheadMs: 1500,
      trimTimelineClip: trimTimelineClipSpy,
      addClipEffect: addClipEffectSpy,
      removeClipEffect: removeClipEffectSpy,
    });

    // 1. SpeedRampPanel アクション経由で「早送り→等速」を選択し、リタイム適用ボタンを実行
    let latestConfig: SpeedRampConfig = createDefaultSpeedRampConfig();
    let applyPromise: Promise<unknown> | null = null;
    const panelActions = createSpeedRampPanelActions({
      clipId: clipA.id,
      sourceDurationMs: clipA.durationMs,
      playheadOffsetMs: 1500,
      config: latestConfig,
      onChange: (next) => {
        latestConfig = next;
        clipSpeedRampActions.setClipConfig(clipA.id, next, clipA.durationMs);
      },
      onApply: (_id, cfg) => {
        applyPromise = applyClipSpeedRampToTimeline(studio, "v1", clipA, cfg, clipA.durationMs);
      },
    });

    panelActions.selectPreset("montage-jump-in");
    const expectedRetimedMs = Math.round(computeRetimedDurationMs(latestConfig, clipA.durationMs));
    const applyActions = createSpeedRampPanelActions({
      clipId: clipA.id,
      sourceDurationMs: clipA.durationMs,
      playheadOffsetMs: 1500,
      config: latestConfig,
      onChange: (next) => {
        latestConfig = next;
      },
      onApply: (_id, cfg) => {
        applyPromise = applyClipSpeedRampToTimeline(studio, "v1", clipA, cfg, clipA.durationMs);
      },
    });
    const returnedRetimedMs = applyActions.apply();
    expect(Math.round(returnedRetimedMs)).toBe(expectedRetimedMs);
    expect(applyPromise).not.toBeNull();
    await applyPromise;

    // タイムライン更新ハンドラがエラーなく呼ばれ、クリップ A の尺と実効速度エフェクトが更新される
    expect(trimTimelineClipSpy).toHaveBeenCalledTimes(1);
    expect(trimCalls[0]).toEqual({
      trackId: "v1",
      clipId: clipA.id,
      patch: { durationMs: expectedRetimedMs },
    });
    expect(addClipEffectSpy).toHaveBeenCalledTimes(1);
    expect(addedEffects[0]?.kind).toBe("speed");
    expect(addedEffects[0]?.enabled).toBe(true);
    expect(addedEffects[0]?.intensity).toBeCloseTo(clipA.durationMs / expectedRetimedMs, 2);

    const updatedV1 = liveTimeline.tracks.find((t) => t.id === "v1");
    const updatedClipA = updatedV1?.clips.find((c) => c.id === clipA.id);
    const untouchedClipB = updatedV1?.clips.find((c) => c.id === clipB.id);
    expect(updatedClipA?.durationMs).toBe(expectedRetimedMs);
    expect(updatedClipA?.effects.some((e) => e.kind === "speed" && e.enabled)).toBe(true);
    expect(untouchedClipB?.durationMs).toBe(4000);
    expect(untouchedClipB?.effects).toHaveLength(0);

    // 2. 適用後の TimelineInspector 再描画でも元尺 5.00s が保持され（二重短縮しない）、適用済インジケータが表示される
    const appliedHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, liveTimeline, {
          selectedTrackId: "v1",
          selectedClipId: clipA.id,
          playheadMs: 1000,
        }),
        initialSpeedRampOpen: true,
      }),
    );
    expect(appliedHtml).toContain('data-testid="clip-speed-ramp-active-dot"');
    expect(appliedHtml).toContain("リタイム適用済");
    expect(appliedHtml).toContain("5.00s");
    expect(appliedHtml).toContain(formatDurationSeconds(expectedRetimedMs));

    // シーク逆変換もリタイム後の出力位置へ整合する
    const appliedStateA = clipSpeedRampActions.getClipState(clipA.id);
    expect(updatedClipA).toBeDefined();
    if (!updatedClipA) return;
    const seekedTimelineMs = computeTimelinePlayheadForSourceOffset(
      updatedClipA,
      appliedStateA,
      clipA.durationMs,
    );
    expect(seekedTimelineMs).toBe(updatedClipA.startMs + expectedRetimedMs);

    // 3. リセットして再適用すると元の尺 (5000ms) に戻り、速度エフェクトもクリーンに解除される
    const resetResult = await applyClipSpeedRampToTimeline(
      studio,
      "v1",
      updatedClipA,
      createDefaultSpeedRampConfig(),
    );
    expect(resetResult.retimedDurationMs).toBe(5000);
    expect(resetResult.effectSpec).toBeNull();
    expect(removeClipEffectSpy).toHaveBeenCalledTimes(1);
    expect(removedEffectIds).toHaveLength(1);

    const restoredClipA = liveTimeline.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === clipA.id);
    expect(restoredClipA?.durationMs).toBe(5000);
    expect(restoredClipA?.effects.some((e) => e.kind === "speed")).toBe(false);
  });
});
