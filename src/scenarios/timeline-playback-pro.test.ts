import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { AudioMixerPanel } from "../features/timeline/AudioMixerPanel";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import {
  applyColorGradeClipboard,
  clampWheelPoint,
  createColorGradeClipboard,
  deriveWheelsFromClipAdjustment,
  mapWheelsToClipAdjustment,
  resetSingleColorWheel,
  ZERO_THREE_WAY_WHEELS,
} from "../features/timeline/colorWheelsModel";
import { MediaPool } from "../features/timeline/MediaPool";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import {
  advancePlayheadMs,
  applyShuttleKey,
  computeClipFadeEnvelope,
  computeLiveAudioMeters,
  computePreviewFrameThrottleMs,
  computeStereoPanGains,
  dbToFaderRatio,
  dbToLinearGain,
  faderRatioToDb,
  formatMixerDb,
  formatPanLabel,
  formatShuttleRateLabel,
  INITIAL_AUDIO_MIXER_STATE,
  INITIAL_SHUTTLE_STATE,
  linearToDb,
  MIN_MIXER_DB,
  quantizePreviewFrameTimeMs,
  resetAudioMixerState,
  setShuttleSpeedPreset,
} from "../features/timeline/playbackEngine";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockTimelineStudio(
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
      version: "0.0.2",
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

describe("Timeline プロ再生・3 連カラーホイール・Fairlight ミキサー利用者シナリオ (Issue #24・#25)", () => {
  it("シナリオ 1: J/K/L シャトル速度制御・rAF タイムコード進行・フレームプレビュースロットリング", () => {
    // 初期停止状態から L で 1x 再生 → もう 1 回 L で 2x 倍速
    let shuttle = applyShuttleKey(INITIAL_SHUTTLE_STATE, "l");
    expect(shuttle).toEqual({ isPlaying: true, rate: 1, preferredForwardRate: 1 });
    shuttle = applyShuttleKey(shuttle, "l");
    expect(shuttle).toEqual({ isPlaying: true, rate: 2, preferredForwardRate: 2 });
    expect(formatShuttleRateLabel(shuttle.rate)).toBe("2x");

    // J で段階的に減速 (2x -> 1x -> 0.5x -> 停止 -> -1x -> -2x)
    shuttle = applyShuttleKey(shuttle, "j");
    expect(shuttle.rate).toBe(1);
    shuttle = applyShuttleKey(shuttle, "j");
    expect(shuttle.rate).toBe(0.5);
    shuttle = applyShuttleKey(shuttle, "j");
    expect(shuttle.isPlaying).toBe(false);
    expect(shuttle.rate).toBe(0);
    shuttle = applyShuttleKey(shuttle, "j");
    expect(shuttle.rate).toBe(-1);
    shuttle = applyShuttleKey(shuttle, "j");
    expect(shuttle.rate).toBe(-2);
    expect(formatShuttleRateLabel(shuttle.rate)).toBe("REV 2x");

    // K で即時停止し、0.5x プリセット選択後に Space で 0.5x 再生開始
    shuttle = applyShuttleKey(shuttle, "k");
    expect(shuttle.isPlaying).toBe(false);
    expect(shuttle.rate).toBe(0);

    shuttle = setShuttleSpeedPreset(shuttle, 0.5);
    expect(shuttle.preferredForwardRate).toBe(0.5);
    expect(shuttle.isPlaying).toBe(false);

    shuttle = applyShuttleKey(shuttle, "space");
    expect(shuttle.isPlaying).toBe(true);
    expect(shuttle.rate).toBe(0.5);

    // 再生中に 2x プリセットへ切替 → 即座に 2x で継続
    shuttle = setShuttleSpeedPreset(shuttle, 2);
    expect(shuttle.rate).toBe(2);

    // Space で一時停止
    shuttle = applyShuttleKey(shuttle, "space");
    expect(shuttle.isPlaying).toBe(false);

    // rAF タイムコード進行: 2x で 50ms 経過 -> +100ms、末尾到達時のループと停止
    const forwardStep = advancePlayheadMs({
      currentMs: 1000,
      deltaMs: 50,
      rate: 2,
      totalDurationMs: 5000,
      loopPlayback: false,
    });
    expect(forwardStep).toEqual({ nextMs: 1100, reachedBoundary: false, shouldStop: false });

    const loopWrap = advancePlayheadMs({
      currentMs: 4960,
      deltaMs: 40,
      rate: 2,
      totalDurationMs: 5000,
      loopPlayback: true,
    });
    expect(loopWrap.reachedBoundary).toBe(true);
    expect(loopWrap.shouldStop).toBe(false);
    expect(loopWrap.nextMs).toBe(40);

    const stopAtEnd = advancePlayheadMs({
      currentMs: 4960,
      deltaMs: 40,
      rate: 2,
      totalDurationMs: 5000,
      loopPlayback: false,
    });
    expect(stopAtEnd).toEqual({ nextMs: 5000, reachedBoundary: true, shouldStop: true });

    // 逆再生で先頭到達時のループ折り返し
    const reverseWrap = advancePlayheadMs({
      currentMs: 20,
      deltaMs: 50,
      rate: -1,
      totalDurationMs: 5000,
      loopPlayback: true,
    });
    expect(reverseWrap.reachedBoundary).toBe(true);
    expect(reverseWrap.shouldStop).toBe(false);
    expect(reverseWrap.nextMs).toBe(4970);

    // プレビューフレーム更新間隔（Issue #416: 15fps/66ms 上限を撤廃し 30fps 等速更新を維持）
    expect(computePreviewFrameThrottleMs(false, 0)).toBe(33);
    expect(computePreviewFrameThrottleMs(true, 1)).toBe(33);
    expect(computePreviewFrameThrottleMs(true, 2)).toBe(33);
    expect(quantizePreviewFrameTimeMs(1015, 30, false, 0)).toBe(1000);
    expect(quantizePreviewFrameTimeMs(1015, 30, true, 1)).toBe(1000);
  });

  it("シナリオ 2: 64 点実波形ピーク × ゲイン × パン × ミュート/ソロ × ダッキング × フェードのライブ L/R VU 計算", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Audio_VU_Scenario",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/bgm_theme.wav", "/media/voice_over.wav"],
    });
    const [bgmAsset, voiceAsset] = added.addedAssets;
    expect(bgmAsset.waveformPeaks.length).toBe(64);

    await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_bgm",
      items: [{ assetId: bgmAsset.id, durationMs: 10000 }],
      placementMode: "append",
    });
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_ambient",
      items: [{ assetId: voiceAsset.id, durationMs: 4000 }],
      placementMode: "append",
      startMs: 2000,
    });

    const bgmClipId = timeline.tracks.find((t) => t.id === "a_bgm")?.clips[0]?.id ?? "";

    // 1. 通常再生中の VU 出力は正の値を持ち、停止中より大きい
    const playingVu = computeLiveAudioMeters({
      timeline,
      mediaAssets: added.project.mediaPool,
      playheadMs: 3000,
      isPlaying: true,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    const pausedVu = computeLiveAudioMeters({
      timeline,
      mediaAssets: added.project.mediaPool,
      playheadMs: 3000,
      isPlaying: false,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(playingVu.master.left).toBeGreaterThan(pausedVu.master.left);
    expect(playingVu.tracks.a_bgm.audible).toBe(true);
    expect(playingVu.tracks.a_bgm.left).toBeGreaterThan(0);

    // 2. BGM ゲイン -12dB + 左パン (-1) で右チャンネルが 0 に絞られる
    const pannedLeftVu = computeLiveAudioMeters({
      timeline,
      mediaAssets: added.project.mediaPool,
      playheadMs: 500, // voice 未再生区間 (BGM のみ)
      isPlaying: true,
      mixerState: {
        ...INITIAL_AUDIO_MIXER_STATE,
        tracks: { a_bgm: { volumeDb: -6, pan: -1 } },
      },
    });
    expect(pannedLeftVu.tracks.a_bgm.left).toBeGreaterThan(0);
    expect(pannedLeftVu.tracks.a_bgm.right).toBe(0);

    // 3. フェードイン 1000ms 設定時、開始直後 (100ms) は 5000ms より大きく減衰する
    const fadeStartVu = computeLiveAudioMeters({
      timeline,
      mediaAssets: added.project.mediaPool,
      playheadMs: 100,
      isPlaying: true,
      mixerState: {
        ...INITIAL_AUDIO_MIXER_STATE,
        clipFades: { [bgmClipId]: { fadeInMs: 1000, fadeOutMs: 1000 } },
      },
    });
    const fadeMidVu = computeLiveAudioMeters({
      timeline,
      mediaAssets: added.project.mediaPool,
      playheadMs: 5000,
      isPlaying: true,
      mixerState: {
        ...INITIAL_AUDIO_MIXER_STATE,
        clipFades: { [bgmClipId]: { fadeInMs: 1000, fadeOutMs: 1000 } },
      },
    });
    expect(fadeStartVu.tracks.a_bgm.peakDb).toBeLessThan(fadeMidVu.tracks.a_bgm.peakDb);

    // 4. ダッキング ON で A2 現場音再生区間 (3000ms) の A1 BGM が減衰＆ducked=true になる
    timeline = await client.upsertDuckingRule({
      projectId: project.id,
      rule: {
        id: "duck_bgm_on_voice",
        triggerTrackId: "a_ambient",
        targetTrackId: "a_bgm",
        attenuationDb: -14,
        attackMs: 100,
        releaseMs: 350,
        enabled: true,
      },
    });
    const duckedVu = computeLiveAudioMeters({
      timeline,
      mediaAssets: added.project.mediaPool,
      playheadMs: 3000,
      isPlaying: true,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(duckedVu.tracks.a_bgm.ducked).toBe(true);
    expect(duckedVu.tracks.a_bgm.peakDb).toBeLessThan(playingVu.tracks.a_bgm.peakDb);

    // 5. ソロ ON（A2 のみ）で A1 BGM は無音化される
    const soloTl = await client.setTrackState({
      projectId: project.id,
      trackId: "a_ambient",
      solo: true,
    });
    const soloVu = computeLiveAudioMeters({
      timeline: soloTl,
      mediaAssets: added.project.mediaPool,
      playheadMs: 3000,
      isPlaying: true,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(soloVu.tracks.a_bgm.audible).toBe(false);
    expect(soloVu.tracks.a_bgm.left).toBe(0);
    expect(soloVu.tracks.a_ambient.audible).toBe(true);
    expect(soloVu.tracks.a_ambient.left).toBeGreaterThan(0);

    // 6. マスターミュートでマスター出力 L/R が完全に 0 になる
    const mutedMasterVu = computeLiveAudioMeters({
      timeline: soloTl,
      mediaAssets: added.project.mediaPool,
      playheadMs: 3000,
      isPlaying: true,
      mixerState: { ...INITIAL_AUDIO_MIXER_STATE, masterMuted: true },
    });
    expect(mutedMasterVu.master.left).toBe(0);
    expect(mutedMasterVu.master.right).toBe(0);
    expect(mutedMasterVu.master.peakDb).toBe(MIN_MIXER_DB);
  });

  it("シナリオ 3: 3 連カラーホイール (Lift / Gamma / Gain) 色調マッピングとクリップ間カラーコピー＆ペースト", async () => {
    // 単位円クランプ（半径 1 を超えるドラッグ位置は円周上へ丸められる）
    const clamped = clampWheelPoint(2, 0);
    expect(clamped).toEqual({ x: 1, y: 0 });
    const diag = clampWheelPoint(1, 1);
    expect(Math.hypot(diag.x, diag.y)).toBeCloseTo(1, 2);

    // Lift / Gamma / Gain 操作 -> ClipColorAdjustment (shadows / exposure / highlights / temperature / tint / contrast)
    const gradedWheels = {
      lift: { x: -0.2, y: 0.1, luma: -0.25 },
      gamma: { x: 0.5, y: 0.2, luma: 0.3 },
      gain: { x: 0.4, y: -0.1, luma: 0.35 },
    };
    const mapped = mapWheelsToClipAdjustment(gradedWheels, {
      ...ZERO_CLIP_ADJUSTMENT,
      saturation: 0.18,
    });
    expect(mapped.shadows).toBe(-0.25);
    expect(mapped.highlights).toBe(0.35);
    expect(mapped.exposure).toBeGreaterThan(0.4);
    expect(mapped.contrast).toBeGreaterThan(0.2);
    expect(mapped.temperature).toBeGreaterThan(0.25);
    expect(mapped.tint).toBeGreaterThan(0.05);
    expect(mapped.saturation).toBe(0.18);

    // 個別リセットで Gamma のみ 0 に戻り、Lift / Gain は維持される
    const afterGammaReset = resetSingleColorWheel(gradedWheels, "gamma");
    expect(afterGammaReset.gamma).toEqual(ZERO_THREE_WAY_WHEELS.gamma);
    expect(afterGammaReset.lift).toEqual(gradedWheels.lift);
    expect(afterGammaReset.gain).toEqual(gradedWheels.gain);

    // 逆変換で既存 ClipColorAdjustment からホイール位置を復元できる
    const derived = deriveWheelsFromClipAdjustment(mapped);
    expect(derived.lift.luma).toBe(-0.25);
    expect(derived.gain.luma).toBe(0.35);

    // 2 本の動画カットへ色調をコピー＆ペーストして完全に揃えられる
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Color_Wheel_Cut_Match",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/cut_01.mp4", "/media/cut_02.mp4"],
    });
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [
        { assetId: added.addedAssets[0].id, durationMs: 4000 },
        { assetId: added.addedAssets[1].id, durationMs: 4000 },
      ],
      placementMode: "append",
    });

    const [cut1, cut2] = timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: "v1",
      clipId: cut1.id,
      adjustment: mapped,
    });

    const gradedCut1 = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(gradedCut1).toBeDefined();

    // 色調をコピー → cut2 へペースト
    const clipboard = createColorGradeClipboard(
      cut1.id,
      cut1.name,
      gradedCut1?.adjustment ?? ZERO_CLIP_ADJUSTMENT,
      gradedWheels,
    );
    const pastedAdj = applyColorGradeClipboard(clipboard);
    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: "v1",
      clipId: cut2.id,
      adjustment: pastedAdj,
    });

    const pastedCut2 = timeline.tracks.find((t) => t.id === "v1")?.clips[1];
    expect(pastedCut2?.adjustment).toEqual(mapped);

    // ColorWheelsPanel & TimelineInspector (カラータブ) の描画検証
    const mockStudio = buildMockTimelineStudio(added.project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: cut2.id,
    });
    const colorTabHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: mockStudio, initialTab: "color" }),
    );
    expect(colorTabHtml).toContain("プライマリ・カラーホイール");
    expect(colorTabHtml).toContain("暗部");
    expect(colorTabHtml).toContain("Lift");
    expect(colorTabHtml).toContain("中間");
    expect(colorTabHtml).toContain("Gamma");
    expect(colorTabHtml).toContain("明部");
    expect(colorTabHtml).toContain("Gain");
    expect(colorTabHtml).toContain('data-testid="color-grade-copy-btn"');
    expect(colorTabHtml).toContain('data-testid="color-grade-paste-btn"');
    expect(colorTabHtml).toContain("コピー");
    expect(colorTabHtml).toContain("貼り付け");

    // クリップボード保持時の ColorWheelsPanel 描画
    const panelWithClipHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, {
        studio: mockStudio,
        selectedClip: pastedCut2 ?? null,
        clipboard,
      }),
    );
    expect(panelWithClipHtml).toContain(`クリップボード: ${cut1.name}`);

    // フィードバック対応: `Tr` / `イン Tr` 省略表記が分かりやすい日本語表記へ改善されている
    const clipTabHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: mockStudio, initialTab: "clip" }),
    );
    expect(clipTabHtml).toContain("トランジション");
    expect(clipTabHtml).not.toContain("イン Tr");

    const mediaPoolHtml = renderToStaticMarkup(createElement(MediaPool, { studio: mockStudio }));
    expect(mediaPoolHtml).toContain("切替効果");
    expect(mediaPoolHtml).not.toContain(">Tr<");
  });

  it("シナリオ 4: Fairlight オーディオミキサー dB 計算・パン・フェード・UI パネル一式描画", async () => {
    resetAudioMixerState();

    // dB <-> リニアゲイン変換 (-48dB = 無音フロア, 0dB = 1.0, +6dB ≈ 1.995, -6dB ≈ 0.501)
    expect(dbToLinearGain(-48)).toBe(0);
    expect(dbToLinearGain(0)).toBeCloseTo(1, 4);
    expect(dbToLinearGain(-6)).toBeCloseTo(0.5012, 3);
    expect(dbToLinearGain(6)).toBeCloseTo(1.9953, 3);
    expect(linearToDb(1)).toBe(0);
    expect(linearToDb(0)).toBe(-48);
    expect(formatMixerDb(-48)).toBe("-∞ dB");
    expect(formatMixerDb(0)).toBe("0.0 dB");
    expect(formatMixerDb(4.5)).toBe("+4.5 dB");

    // フェーダー比率 (-48..+12dB): 0dB は 80% の位置
    expect(dbToFaderRatio(0)).toBeCloseTo(0.8, 4);
    expect(faderRatioToDb(0.8)).toBe(0);
    expect(faderRatioToDb(1)).toBe(12);
    expect(faderRatioToDb(0)).toBe(-48);

    // パン計算とラベル表記
    expect(formatPanLabel(0)).toBe("C");
    expect(formatPanLabel(-0.65)).toBe("L65");
    expect(formatPanLabel(0.4)).toBe("R40");
    expect(computeStereoPanGains(0).left).toBeCloseTo(1, 3);
    expect(computeStereoPanGains(0).right).toBeCloseTo(1, 3);
    expect(computeStereoPanGains(-1).right).toBeCloseTo(0, 4);
    expect(computeStereoPanGains(1).left).toBeCloseTo(0, 4);

    // クリップフェードエンベロープ
    expect(computeClipFadeEnvelope(0, 4000, 1000, 1000)).toBe(0);
    expect(computeClipFadeEnvelope(500, 4000, 1000, 1000)).toBeCloseTo(0.5, 3);
    expect(computeClipFadeEnvelope(2000, 4000, 1000, 1000)).toBe(1);
    expect(computeClipFadeEnvelope(3500, 4000, 1000, 1000)).toBeCloseTo(0.5, 3);
    expect(computeClipFadeEnvelope(4000, 4000, 1000, 1000)).toBe(0);

    // ProgramMonitor / MultiTrackTimeline / AudioMixerPanel の実コンポーネント描画検証
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Fairlight_Mixer_UI",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/clip_a.mp4", "/media/bgm.wav"],
    });
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 6000 }],
      placementMode: "append",
    });
    timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_bgm",
      items: [{ assetId: added.addedAssets[1].id, durationMs: 6000 }],
      placementMode: "append",
    });

    const mockStudio = buildMockTimelineStudio(added.project, timeline);

    const monitorHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio: mockStudio }));
    expect(monitorHtml).toContain("0.5x");
    expect(monitorHtml).toContain("1x");
    expect(monitorHtml).toContain("2x");
    expect(monitorHtml).toContain("シャトル再生速度");

    const timelineWithMixerHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: mockStudio, initialMixerOpen: true }),
    );
    expect(timelineWithMixerHtml).toContain("ミキサー");
    expect(timelineWithMixerHtml).toContain('data-testid="audio-mixer-panel"');
    expect(timelineWithMixerHtml).toContain("MASTER");
    expect(timelineWithMixerHtml).toContain("A1");
    expect(timelineWithMixerHtml).toContain("A2");
    expect(timelineWithMixerHtml).toContain("A3");
    expect(timelineWithMixerHtml).toContain("クリップフェード");

    const mixerOnlyHtml = renderToStaticMarkup(
      createElement(AudioMixerPanel, { studio: mockStudio }),
    );
    expect(mixerOnlyHtml).toContain("選択オーディオクリップのフェードイン (ms)");
    expect(mixerOnlyHtml).toContain("選択オーディオクリップのフェードアウト (ms)");
    expect(mixerOnlyHtml).toContain("マスターミュート");
  });
});
