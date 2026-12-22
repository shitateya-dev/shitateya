import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  executeBatchSceneSplitsOnClient,
  executeSilenceRippleCutOnClient,
  type StudioStateController,
} from "../app/useStudioState";
import { AutoCutScenePanel } from "../features/timeline/AutoCutScenePanel";
import {
  type AudioEnvelopeSample,
  dbToLinearAmplitude,
  detectSceneCutsFromFrames,
  detectSilenceAndSpeechSegments,
  extractEnvelopeFromMediaUrl,
  type FrameLumaHistogram,
  planBatchSceneSplits,
  planSilenceRippleCutEdits,
  sampleVideoFrameHistograms,
} from "../features/timeline/autoCutSceneEngine";
import { ProEditsInspectorTab } from "../features/timeline/ProEditsInspectorTab";
import { resetProEditsState } from "../features/timeline/proEditsStore";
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
  const firstVideoTrack = timeline.tracks.find((t) => t.kind === "video" && t.clips.length > 0);

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.15",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
    density: "laptop",
    viewportWidth: 1280,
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
    playheadMs: 1200,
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

function buildStepEnvelope(
  segments: ReadonlyArray<{
    readonly startMs: number;
    readonly endMs: number;
    readonly db: number;
  }>,
  stepMs = 20,
): AudioEnvelopeSample[] {
  const frames: AudioEnvelopeSample[] = [];
  for (const seg of segments) {
    for (let t = seg.startMs; t < seg.endMs; t += stepMs) {
      const dur = Math.min(stepMs, seg.endMs - t);
      const amp = dbToLinearAmplitude(seg.db);
      frames.push({
        offsetMs: t,
        durationMs: dur,
        peak: amp,
        rms: amp,
        db: seg.db,
      });
    }
  }
  return frames;
}

function makeHistogramFrame(
  offsetMs: number,
  activeBin: number,
  meanLuma: number,
): FrameLumaHistogram {
  const lumaBins = new Array<number>(16).fill(0.01);
  lumaBins[activeBin] = 0.85;
  return { offsetMs, lumaBins, meanLuma };
}

describe("Issue #324: 無音自動カット・シーン自動分割のスタジオ機能シナリオ", () => {
  afterEach(() => {
    resetProEditsState();
  });

  it("シナリオ 1: トーク動画の無音区間を余白付きで正確に検出し、一括リップルカットで後続クリップを重なりなく左詰めできる", async () => {
    // 10秒のトーク動画:
    //  - 0..2000ms: 発話1 (-12dB)
    //  - 2000..2300ms: 短い息継ぎ (300ms < minSilenceMs=450ms → 切らない！)
    //  - 2300..3000ms: 発話1続き (-14dB)
    //  - 3000..5000ms: 長い無音1 (2000ms, -52dB → 余白80msを両側に残して 3080..4920ms をカット)
    //  - 5000..8000ms: 発話2 (-10dB)
    //  - 8000..10000ms: 末尾無音2 (2000ms, -54dB → 余白80msを左に残して 8080..10000ms をカット)
    const envelope = buildStepEnvelope([
      { startMs: 0, endMs: 2000, db: -12 },
      { startMs: 2000, endMs: 2300, db: -48 },
      { startMs: 2300, endMs: 3000, db: -14 },
      { startMs: 3000, endMs: 5000, db: -52 },
      { startMs: 5000, endMs: 8000, db: -10 },
      { startMs: 8000, endMs: 10000, db: -54 },
    ]);

    const detection = detectSilenceAndSpeechSegments(
      { durationMs: 10_000, envelope, sourceMode: "pcm" },
      { thresholdDb: -32, minSilenceMs: 450, paddingMs: 80, minSpeechMs: 200 },
    );

    expect(detection.silenceSegments).toHaveLength(2);
    expect(detection.silenceSegments[0]).toMatchObject({
      startMs: 3080,
      endMs: 4920,
      durationMs: 1840,
    });
    expect(detection.silenceSegments[1]).toMatchObject({
      startMs: 8080,
      endMs: 10_000,
      durationMs: 1920,
    });

    // 発話の前後 80ms が確実に残され、語頭・語尾が欠けない
    expect(detection.speechSegments).toHaveLength(2);
    expect(detection.speechSegments[0]).toMatchObject({
      startMs: 0,
      endMs: 3080,
      durationMs: 3080,
    });
    expect(detection.speechSegments[1]).toMatchObject({
      startMs: 4920,
      endMs: 8080,
      durationMs: 3160,
    });

    expect(detection.totalSpeechMs).toBe(6240);
    expect(detection.totalSavedMs).toBe(3760);
    expect(detection.savedPercent).toBe(37.6);

    // 実際のタイムライン上（クリップ A + 後続クリップ B・C）で計画とクライアント実行を検証
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "トーク動画ジャンプカット検証",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/talk_main.mp4", "/media/broll_outro.mp4", "/media/end_card.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [
        { assetId: added.addedAssets[0].id, name: "本編トーク", durationMs: 10_000 },
        { assetId: added.addedAssets[1].id, name: "補足インサート", durationMs: 3000 },
        { assetId: added.addedAssets[2].id, name: "エンディング", durationMs: 2000 },
      ],
    });

    const v1Before = timeline.tracks.find((t) => t.id === "v1");
    expect(v1Before?.clips).toHaveLength(3);
    const mainClip = v1Before?.clips[0];
    const outroClip = v1Before?.clips[1];
    const endClip = v1Before?.clips[2];
    expect(mainClip).toBeDefined();
    expect(outroClip).toBeDefined();
    expect(endClip).toBeDefined();
    if (!mainClip || !outroClip || !endClip) return;

    const plan = planSilenceRippleCutEdits(mainClip, detection.speechSegments, [
      outroClip,
      endClip,
    ]);
    expect(plan.hasChanges).toBe(true);
    expect(plan.totalSavedMs).toBe(3760);
    expect(plan.replacementClips).toEqual([
      expect.objectContaining({ startMs: 0, durationMs: 3080, sourceInMs: 0 }),
      expect.objectContaining({ startMs: 3080, durationMs: 3160, sourceInMs: 4920 }),
    ]);
    expect(plan.downstreamShifts).toEqual([
      expect.objectContaining({
        clipId: outroClip.id,
        fromStartMs: 10_000,
        toStartMs: 6240,
        deltaMs: -3760,
      }),
      expect.objectContaining({
        clipId: endClip.id,
        fromStartMs: 13_000,
        toStartMs: 9240,
        deltaMs: -3760,
      }),
    ]);

    const applied = await executeSilenceRippleCutOnClient({
      client,
      project: added.project,
      timeline,
      trackId: "v1",
      clipId: mainClip.id,
      speechSegments: detection.speechSegments,
    });
    expect(applied).not.toBeNull();
    if (!applied) return;

    expect(applied.replacementClipIds).toHaveLength(2);
    expect(applied.totalSavedMs).toBe(3760);
    expect(applied.shiftedDownstreamCount).toBe(2);

    const v1After = applied.timeline.tracks.find((t) => t.id === "v1");
    expect(v1After?.clips).toHaveLength(4);
    const clipsAfter = v1After?.clips ?? [];

    // すべてのクリップが隙間・重なりゼロで連続配置され、総尺が 15000ms -> 11240ms に短縮される
    expect(clipsAfter[0]).toMatchObject({ startMs: 0, durationMs: 3080, sourceInMs: 0 });
    expect(clipsAfter[1]).toMatchObject({ startMs: 3080, durationMs: 3160, sourceInMs: 4920 });
    expect(clipsAfter[2]).toMatchObject({ id: outroClip.id, startMs: 6240, durationMs: 3000 });
    expect(clipsAfter[3]).toMatchObject({ id: endClip.id, startMs: 9240, durationMs: 2000 });
    expect(applied.timeline.totalDurationMs).toBe(11_240);

    for (let i = 1; i < clipsAfter.length; i += 1) {
      const prevEnd = clipsAfter[i - 1].startMs + clipsAfter[i - 1].durationMs;
      expect(clipsAfter[i].startMs).toBeGreaterThanOrEqual(prevEnd);
    }
  });

  it("シナリオ 2: PCM 音声波形およびオフライン決定フォールバックから無音を検出し、極短ノイズ断片を除外する", async () => {
    const sampleRate = 8000;
    const totalMs = 4000;
    const samples = new Float32Array((sampleRate * totalMs) / 1000);
    // 0..1500ms: 発話サイン波 (振幅 0.45 ≒ -7dB)
    for (let i = 0; i < sampleRate * 1.5; i += 1) {
      samples[i] = 0.45 * Math.sin((2 * Math.PI * 300 * i) / sampleRate);
    }
    // 1500..2600ms: 無音 (中央 2000..2040ms に 40ms の単発クリックノイズあり → minSpeechMs で除外)
    for (let i = sampleRate * 2.0; i < sampleRate * 2.04; i += 1) {
      samples[i] = 0.4;
    }
    // 2600..4000ms: 発話サイン波
    for (let i = sampleRate * 2.6; i < samples.length; i += 1) {
      samples[i] = 0.42 * Math.sin((2 * Math.PI * 260 * i) / sampleRate);
    }

    const pcmResult = detectSilenceAndSpeechSegments(
      { durationMs: totalMs, pcm: { samples, sampleRate, windowMs: 20 } },
      { thresholdDb: -32, minSilenceMs: 400, paddingMs: 60, minSpeechMs: 200 },
    );

    expect(pcmResult.sourceMode).toBe("pcm");
    expect(pcmResult.speechSegments).toHaveLength(2);
    expect(pcmResult.silenceSegments).toHaveLength(1);
    expect(pcmResult.totalSavedMs).toBeGreaterThan(700);

    // オフライン・非デコード環境でのフォールバック抽出
    const fallback = await extractEnvelopeFromMediaUrl({
      mediaUrl: "/local/unloaded_clip.mp4",
      seedText: "offline_demo_clip",
      durationMs: 10_000,
    });
    expect(fallback.sourceMode).toBe("deterministic_fallback");
    expect(fallback.envelope.length).toBeGreaterThan(50);

    const fallbackDetected = detectSilenceAndSpeechSegments({
      durationMs: 10_000,
      envelope: fallback.envelope,
      sourceMode: fallback.sourceMode,
    });
    expect(fallbackDetected.silenceSegments.length).toBeGreaterThanOrEqual(2);
    expect(fallbackDetected.totalSavedMs).toBeGreaterThan(1000);
  });

  it("シナリオ 3: 複数ショット映像のシーン切り替わりを正確に検出し、感度調整・最短カット長デバウンス・チェック除外付きで一括分割できる", async () => {
    // 9秒の書き出し済み映像（300ms 刻み）:
    //  - 0..2700ms: ショット1（暗室 bin=2, luma=0.18）
    //  - 3000..5700ms: ショット2（屋外明所 bin=13, luma=0.84）→ 3000ms で強い切替！
    //    ※ 3300ms にも微小な再切替候補を混ぜて minShotMs=600 で抑止されることを検証
    //  - 6000..9000ms: ショット3（中輝度スタジオ bin=7, luma=0.45）→ 6000ms で強い切替！
    const frames: FrameLumaHistogram[] = [];
    for (let t = 0; t <= 9000; t += 300) {
      if (t < 3000) {
        frames.push(makeHistogramFrame(t, 2, 0.18));
      } else if (t === 3000) {
        frames.push(makeHistogramFrame(t, 14, 0.88));
      } else if (t < 6000) {
        // 3000ms の強カット直後の 3300ms で露出が落ち着く（300ms 間隔なので minShotMs=600 で抑止される）
        frames.push(makeHistogramFrame(t, 12, 0.78));
      } else {
        frames.push(makeHistogramFrame(t, 6, 0.42));
      }
    }

    const detected = detectSceneCutsFromFrames(frames, 9000, {
      sensitivity: 0.55,
      minShotMs: 600,
    });

    expect(detected.cuts).toHaveLength(2);
    expect(detected.cuts.map((c) => c.offsetMs)).toEqual([3000, 6000]);
    for (const cut of detected.cuts) {
      expect(cut.confidence).toBeGreaterThanOrEqual(0.5);
      expect(cut.confidence).toBeLessThanOrEqual(1);
    }

    // 感度を最低寄り（0.10）に下げるとしきい値が上がり、高感度（0.90）より検出件数以下になる
    const lowSens = detectSceneCutsFromFrames(frames, 9000, {
      sensitivity: 0.1,
      minShotMs: 600,
    });
    const highSens = detectSceneCutsFromFrames(frames, 9000, {
      sensitivity: 0.9,
      minShotMs: 250,
    });
    expect(highSens.thresholdScore).toBeLessThan(lowSens.thresholdScore);
    expect(highSens.cuts.length).toBeGreaterThanOrEqual(lowSens.cuts.length);

    // ユーザーが 2 件目の誤検出チェックを外した場合、1 件目だけ分割計画へ含まれる
    const toggledCuts = detected.cuts.map((cut, idx) => ({
      ...cut,
      enabled: idx === 0,
    }));

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "シーン自動分割検証プロジェクト",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#101216" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/rendered_export.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "書き出し済み本編", durationMs: 9000 }],
    });

    const sourceClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(sourceClip).toBeDefined();
    if (!sourceClip) return;

    const fullPlan = planBatchSceneSplits(sourceClip, detected.cuts);
    expect(fullPlan.splitTimestampsAscMs).toEqual([3000, 6000]);
    expect(fullPlan.splitTimestampsDescMs).toEqual([6000, 3000]);
    expect(fullPlan.resultingClipCount).toBe(3);

    const toggledPlan = planBatchSceneSplits(sourceClip, toggledCuts);
    expect(toggledPlan.splitTimestampsDescMs).toEqual([3000]);
    expect(toggledPlan.resultingClipCount).toBe(2);

    // 全選択（2か所）で実際にタイムラインクリップを一括分割
    const splitResult = await executeBatchSceneSplitsOnClient({
      client,
      project: added.project,
      timeline,
      trackId: "v1",
      clipId: sourceClip.id,
      cuts: detected.cuts,
    });
    expect(splitResult).not.toBeNull();
    if (!splitResult) return;

    expect(splitResult.splitCount).toBe(2);
    expect(splitResult.resultingClipCount).toBe(3);
    const clipsAfter = splitResult.timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    expect(clipsAfter).toHaveLength(3);
    expect(clipsAfter[0]).toMatchObject({ startMs: 0, durationMs: 3000, sourceInMs: 0 });
    expect(clipsAfter[1]).toMatchObject({ startMs: 3000, durationMs: 3000, sourceInMs: 3000 });
    expect(clipsAfter[2]).toMatchObject({ startMs: 6000, durationMs: 3000, sourceInMs: 6000 });

    // ブラウザオフライン時の映像サンプリングフォールバックも決定的に複数シーンを検出する
    const sampled = await sampleVideoFrameHistograms({
      videoUrl: "/local/rendered_export.mp4",
      seedText: "scene_fallback_demo",
      durationMs: 10_000,
    });
    expect(sampled.sourceMode).toBe("deterministic_fallback");
    const fallbackScene = detectSceneCutsFromFrames(sampled.frames, 10_000);
    expect(fallbackScene.cuts.length).toBeGreaterThanOrEqual(2);
  });

  it("シナリオ 4: ProEditsInspectorTab 内で初期折りたたみ (<details open=false>) として配置され、展開時に純日本語の無音自動カット・シーン自動分割 UI を描画する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "UI 折りたたみ・日本語検証プロジェクト",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#121418" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/youtube_talk.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "解説トーク本編", durationMs: 12_000 }],
    });
    const selectedClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0] ?? null;
    expect(selectedClip).not.toBeNull();

    for (const variant of [
      { density: "laptop" as const, viewportWidth: 1280 },
      { density: "desktop" as const, viewportWidth: 1920 },
    ]) {
      const studio = buildMockStudio(added.project, timeline, {
        density: variant.density,
        viewportWidth: variant.viewportWidth,
        selectedTrackId: "v1",
        selectedClipId: selectedClip?.id ?? null,
      });

      const tabHtml = renderToStaticMarkup(
        createElement(ProEditsInspectorTab, { studio, selectedClip }),
      );

      // 初期状態は <details> が必ず折りたたまれている（open 属性なし）
      const detailsTag =
        tabHtml.match(/<details[^>]*data-testid="auto-cut-scene-details"[^>]*>/)?.[0] ?? "";
      expect(detailsTag).not.toBe("");
      expect(detailsTag).not.toMatch(/\bopen\b/);
      expect(tabHtml).toContain("無音カット・シーン自動分割");

      // 無音自動カットタブ展開時の純日本語ラベル・折り返し防止クラスを確認
      const silenceOpenHtml = renderToStaticMarkup(
        createElement(AutoCutScenePanel, {
          studio,
          selectedClip,
          initialOpen: true,
          initialMode: "silence",
        }),
      );
      expect(silenceOpenHtml).toContain("無音自動カット");
      expect(silenceOpenHtml).toContain("シーン自動分割");
      expect(silenceOpenHtml).toContain("無音しきい値");
      expect(silenceOpenHtml).toContain("最短無音時間");
      expect(silenceOpenHtml).toContain("発話の前後余白");
      expect(silenceOpenHtml).toContain("無音を解析");
      expect(silenceOpenHtml).toContain("無音区間を一括カット");
      expect(silenceOpenHtml).toContain("whitespace-nowrap");

      // シーン自動分割タブ展開時の純日本語ラベルを確認
      const sceneOpenHtml = renderToStaticMarkup(
        createElement(AutoCutScenePanel, {
          studio,
          selectedClip,
          initialOpen: true,
          initialMode: "scene",
        }),
      );
      expect(sceneOpenHtml).toContain("検出感度");
      expect(sceneOpenHtml).toContain("最短カット長");
      expect(sceneOpenHtml).toContain("シーン切替を解析");
      expect(sceneOpenHtml).toContain("選択箇所で一括分割");
      expect(sceneOpenHtml).toContain("タイムラインマーカー追加");
    }
  });
});
