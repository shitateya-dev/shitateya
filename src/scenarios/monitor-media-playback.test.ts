import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { renderTimelineFrameToCanvas } from "../app/canvasRenderer";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import {
  buildTimelineAudioChunkUri,
  buildTimelineFrameCacheKey,
  buildTimelineFrameUri,
  clearLiveEngineAudioMeter,
  clearMixerTrackOverride,
  clearProjectMixerOverrides,
  collectRenderableVisualClips,
  computeLiveAudioMeters,
  createTimelineWebAudioEngine,
  evaluateTimelineAudioMixAtMs,
  evaluateTrackDuckingAtMs,
  FrameLruCache,
  getAudioMixerState,
  INITIAL_AUDIO_MIXER_STATE,
  isSubtitleTrackRenderable,
  isVisualClipRenderable,
  isVisualTrackRenderable,
  type LiveEngineAudioMeter,
  MIN_MIXER_DB,
  parseTimelineAudioChunkBinary,
  planLookaheadFrameTimesMs,
  resetAudioMixerState,
  resolveEffectiveTrackPan,
  resolveEffectiveTrackVolumeDb,
  resolveVisibleVisualClipsAt,
  setMixerMasterVolumeDb,
  setMixerTrackPan,
  setMixerTrackVolumeDb,
  toggleMixerMasterMute,
  UNIFIED_AUDIO_SAMPLE_RATE,
} from "../features/timeline/playbackEngine";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMonitorStudioStub(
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
      version: "0.0.4",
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
    playheadMs: 3000,
    setPlayheadMs: noop,
    isPlaying: true,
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

describe("DaVinci 級モニター再生・リアルタイム音声ミキシング・先読みフレームキャッシュ利用者シナリオ (Issue #24)", () => {
  it("シナリオ 1: ダッキング発動時 vs 非発動時 vs music_only 切替時の正確な dB 減衰・アタック/リリース計算", async () => {
    resetAudioMixerState();
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Monitor_Ducking_Scenario",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/bgm_loop.wav", "/media/narration.wav"],
    });
    const [bgmAsset, voiceAsset] = added.addedAssets;

    await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_bgm",
      items: [{ assetId: bgmAsset.id, durationMs: 10000 }],
      placementMode: "append",
    });
    await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_ambient",
      items: [{ assetId: voiceAsset.id, durationMs: 4000 }],
      placementMode: "append",
      startMs: 2000,
    });
    const fullMixTimeline = await client.upsertDuckingRule({
      projectId: project.id,
      rule: {
        id: "duck_bgm_by_voice",
        triggerTrackId: "a_ambient",
        targetTrackId: "a_bgm",
        attenuationDb: -14,
        attackMs: 100,
        releaseMs: 350,
        enabled: true,
      },
    });

    // 1. トリガー非発動区間 (500ms): 減衰 0 dB・リニアゲイン 1.0
    const beforeVoice = evaluateTimelineAudioMixAtMs({
      timeline: fullMixTimeline,
      playheadMs: 500,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(beforeVoice.tracks.a_bgm.ducking.active).toBe(false);
    expect(beforeVoice.tracks.a_bgm.ducking.attenuationDb).toBe(0);
    expect(beforeVoice.tracks.a_bgm.ducking.linearGain).toBe(1);
    expect(beforeVoice.tracks.a_bgm.effectiveDb).toBe(0);
    expect(beforeVoice.activeDuckingCount).toBe(0);

    // 2. アタック途中 (2050ms = 100ms アタックの 50%): 正確に -7.0 dB
    const midAttack = evaluateTrackDuckingAtMs(
      "a_bgm",
      2050,
      fullMixTimeline.tracks,
      fullMixTimeline.duckingRules,
      fullMixTimeline.activeMixPreset,
    );
    expect(midAttack.active).toBe(true);
    expect(midAttack.attenuationDb).toBeCloseTo(-7, 1);
    expect(midAttack.linearGain).toBeCloseTo(10 ** (-7 / 20), 3);

    // 3. ダッキング持続区間 (3000ms, full_mix): 正確に -14.0 dB 減衰
    const fullDuck = evaluateTimelineAudioMixAtMs({
      timeline: fullMixTimeline,
      playheadMs: 3000,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(fullDuck.tracks.a_bgm.ducking.active).toBe(true);
    expect(fullDuck.tracks.a_bgm.ducking.attenuationDb).toBe(-14);
    expect(fullDuck.tracks.a_bgm.ducking.linearGain).toBeCloseTo(10 ** (-14 / 20), 4);
    expect(fullDuck.tracks.a_bgm.effectiveDb).toBe(-14);
    expect(fullDuck.activeDuckingCount).toBe(1);
    expect(fullDuck.maxDuckingAttenuationDb).toBe(-14);

    // 4. リリース途中 (6175ms = 350ms リリースの 50%) とリリース完了後 (6500ms)
    const midRelease = evaluateTrackDuckingAtMs(
      "a_bgm",
      6175,
      fullMixTimeline.tracks,
      fullMixTimeline.duckingRules,
      fullMixTimeline.activeMixPreset,
    );
    expect(midRelease.active).toBe(true);
    expect(midRelease.attenuationDb).toBeCloseTo(-7, 1);

    const afterRelease = evaluateTrackDuckingAtMs(
      "a_bgm",
      6500,
      fullMixTimeline.tracks,
      fullMixTimeline.duckingRules,
      fullMixTimeline.activeMixPreset,
    );
    expect(afterRelease.active).toBe(false);
    expect(afterRelease.attenuationDb).toBe(0);
    expect(afterRelease.linearGain).toBe(1);

    // 5. music_only 切替時 (3000ms): 現場音は除外され BGM のダッキング減衰が解除 (0 dB 復帰)
    const musicOnlyTimeline = await client.setAudioMixPreset({
      projectId: project.id,
      preset: "music_only",
    });
    const musicOnlyMix = evaluateTimelineAudioMixAtMs({
      timeline: musicOnlyTimeline,
      playheadMs: 3000,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(musicOnlyMix.tracks.a_ambient.excludedByPreset).toBe(true);
    expect(musicOnlyMix.tracks.a_ambient.audible).toBe(false);
    expect(musicOnlyMix.tracks.a_ambient.effectiveLinearGain).toBe(0);
    expect(musicOnlyMix.tracks.a_bgm.ducking.active).toBe(false);
    expect(musicOnlyMix.tracks.a_bgm.ducking.attenuationDb).toBe(0);
    expect(musicOnlyMix.tracks.a_bgm.effectiveDb).toBe(0);
    expect(musicOnlyMix.tracks.a_bgm.effectiveDb - fullDuck.tracks.a_bgm.effectiveDb).toBe(14);
    expect(musicOnlyMix.activeDuckingCount).toBe(0);

    // ライブ VU メーターへもダッキング減衰と解除が正確に連動する
    const fullMixMeters = computeLiveAudioMeters({
      timeline: fullMixTimeline,
      mediaAssets: added.project.mediaPool,
      playheadMs: 3000,
      isPlaying: true,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    const musicOnlyMeters = computeLiveAudioMeters({
      timeline: musicOnlyTimeline,
      mediaAssets: added.project.mediaPool,
      playheadMs: 3000,
      isPlaying: true,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(fullMixMeters.activeDuckingCount).toBe(1);
    expect(fullMixMeters.maxDuckingAttenuationDb).toBe(-14);
    expect(musicOnlyMeters.activeDuckingCount).toBe(0);
    expect(musicOnlyMeters.tracks.a_bgm.peakDb).toBeGreaterThan(fullMixMeters.tracks.a_bgm.peakDb);
  });

  it("シナリオ 2: クリップフェード IN/OUT・トラックゲイン・パン評価と Web Audio API ミキシング／安全フォールバック", async () => {
    resetAudioMixerState();
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Monitor_Fade_Pan_WebAudio",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/piano.wav"],
    });
    const baseTimeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_bgm",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 10000 }],
      placementMode: "append",
    });

    // クリップ側永続化値 (audioGainDb / fadeInMs / fadeOutMs) とトラック側 gainDb / pan がそのまま評価される
    const persistedTimeline: TimelineSnapshotDto_Serialize = {
      ...baseTimeline,
      tracks: baseTimeline.tracks.map((track) =>
        track.id === "a_bgm"
          ? {
              ...track,
              gainDb: -3,
              pan: -1,
              clips: track.clips.map((clip) => ({
                ...clip,
                audioGainDb: -3,
                fadeInMs: 1000,
                fadeOutMs: 1000,
              })),
            }
          : track,
      ),
    };

    // フェードイン 50% (500ms): -3dB(track) + -3dB(clip) + -6.0dB(fade 0.5) ≈ -12.0dB, 左フルパンで右=0
    const fadeInMid = evaluateTimelineAudioMixAtMs({
      timeline: persistedTimeline,
      playheadMs: 500,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(fadeInMid.tracks.a_bgm.trackVolumeDb).toBe(-3);
    expect(fadeInMid.tracks.a_bgm.clipVolumeDb).toBe(-3);
    expect(fadeInMid.tracks.a_bgm.fadeEnvelope).toBeCloseTo(0.5, 4);
    expect(fadeInMid.tracks.a_bgm.effectiveDb).toBeCloseTo(-12, 0);
    expect(fadeInMid.tracks.a_bgm.leftLinearGain).toBeGreaterThan(0);
    expect(fadeInMid.tracks.a_bgm.rightLinearGain).toBeCloseTo(0, 5);

    // 定常区間 (5000ms): フェード 1.0 -> -6.0dB、右パン (+1) 上書きで左=0
    const rightPanned = evaluateTimelineAudioMixAtMs({
      timeline: persistedTimeline,
      playheadMs: 5000,
      mixerState: {
        ...INITIAL_AUDIO_MIXER_STATE,
        tracks: { a_bgm: { pan: 1 } },
      },
    });
    expect(rightPanned.tracks.a_bgm.fadeEnvelope).toBe(1);
    expect(rightPanned.tracks.a_bgm.effectiveDb).toBeCloseTo(-6, 1);
    expect(rightPanned.tracks.a_bgm.leftLinearGain).toBeCloseTo(0, 5);
    expect(rightPanned.tracks.a_bgm.rightLinearGain).toBeGreaterThan(0);

    // フェードアウト 50% (9500ms): fadeEnvelope = 0.5, 末尾 (10000ms) で完全無音 (MIN_MIXER_DB)
    const fadeOutMid = evaluateTimelineAudioMixAtMs({
      timeline: persistedTimeline,
      playheadMs: 9500,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(fadeOutMid.tracks.a_bgm.fadeEnvelope).toBeCloseTo(0.5, 4);
    expect(fadeOutMid.tracks.a_bgm.effectiveDb).toBeCloseTo(-12, 0);

    const fadeOutEnd = evaluateTimelineAudioMixAtMs({
      timeline: persistedTimeline,
      playheadMs: 10000,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(fadeOutEnd.tracks.a_bgm.fadeEnvelope).toBe(0);
    expect(fadeOutEnd.tracks.a_bgm.effectiveLinearGain).toBe(0);
    expect(fadeOutEnd.tracks.a_bgm.effectiveDb).toBe(MIN_MIXER_DB);

    // Web Audio API が存在しない環境でも安全に fallback モードで動作する
    const fallbackEngine = createTimelineWebAudioEngine({ createAudioContext: () => null });
    await fallbackEngine.resume();
    fallbackEngine.sync({ evaluation: rightPanned, isPlaying: true, rate: 1 });
    expect(fallbackEngine.getStatus()).toEqual({
      mode: "fallback",
      state: "unavailable",
      activeSourceCount: 0,
      decodedAssetCount: 0,
    });
    fallbackEngine.dispose();

    // Web Audio API が利用可能な場合、各トラックの GainNode と StereoPannerNode へリアルタイム反映される
    const gainHistory: number[] = [];
    const panHistory: number[] = [];
    const makeParam = (sink?: number[]) => ({
      value: 0,
      setTargetAtTime(val: number) {
        this.value = val;
        sink?.push(val);
      },
    });
    const mockCtx = {
      state: "running",
      currentTime: 1.5,
      destination: {},
      createGain: () => ({ gain: makeParam(gainHistory), connect() {}, disconnect() {} }),
      createStereoPanner: () => ({ pan: makeParam(panHistory), connect() {}, disconnect() {} }),
      createDynamicsCompressor: () => ({
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      suspend: async () => {},
      close: async () => {},
    } as unknown as AudioContext;

    const webAudioEngine = createTimelineWebAudioEngine({ createAudioContext: () => mockCtx });
    webAudioEngine.sync({ evaluation: rightPanned, isPlaying: true, rate: 1 });
    expect(webAudioEngine.getStatus().mode).toBe("web_audio");
    expect(webAudioEngine.getStatus().state).toBe("running");
    expect(panHistory).toContain(1);
    expect(
      gainHistory.some((g) => Math.abs(g - rightPanned.tracks.a_bgm.effectiveLinearGain) < 0.001),
    ).toBe(true);
    webAudioEngine.dispose();
    expect(webAudioEngine.getStatus().mode).toBe("fallback");
  });

  it("シナリオ 3: フレーム先読みキャッシュ (FrameLruCache) のヒット・LRU 昇格・エビクション・リビジョン失効・先読み計画", () => {
    // 1. 再生方向・シャトル速度・ループ境界に応じた先読みタイムスタンプ計画（30fps 等速コマ刻み）
    const forward1x = planLookaheadFrameTimesMs({
      currentTimeMs: 1000,
      fps: 30,
      totalDurationMs: 5000,
      isPlaying: true,
      rate: 1,
      loopPlayback: false,
      lookaheadCount: 4,
    });
    expect(forward1x).toEqual([1000, 1033, 1067, 1100, 1133]);

    const reverse1x = planLookaheadFrameTimesMs({
      currentTimeMs: 1000,
      fps: 30,
      totalDurationMs: 5000,
      isPlaying: true,
      rate: -1,
      loopPlayback: false,
      lookaheadCount: 3,
    });
    expect(reverse1x).toEqual([1000, 967, 933, 900]);

    // ループ有効時は末尾を超えて先頭フレームを先読みする
    const loopWrap = planLookaheadFrameTimesMs({
      currentTimeMs: 4950,
      fps: 30,
      totalDurationMs: 5000,
      isPlaying: true,
      rate: 1,
      loopPlayback: true,
      lookaheadCount: 3,
    });
    expect(loopWrap[0]).toBe(4933);
    expect(loopWrap.some((ms) => ms < 200)).toBe(true);

    // 一時停止中は前後フレームを先読みしコマ送り応答を高める
    const pausedNeighbors = planLookaheadFrameTimesMs({
      currentTimeMs: 1000,
      fps: 30,
      totalDurationMs: 5000,
      isPlaying: false,
      rate: 0,
      loopPlayback: false,
      lookaheadCount: 3,
    });
    expect(pausedNeighbors[0]).toBe(1000);
    expect(pausedNeighbors.some((ms) => ms > 1000)).toBe(true);
    expect(pausedNeighbors.some((ms) => ms < 1000)).toBe(true);

    // 2. LRU リングキャッシュ: ヒット昇格・容量超過時の最古エントリ退避・統計
    const cache = new FrameLruCache<string>(3);
    const k0 = buildTimelineFrameCacheKey({
      projectId: "p1",
      revision: 1,
      timeMs: 0,
      maxWidth: 720,
    });
    const k1 = buildTimelineFrameCacheKey({
      projectId: "p1",
      revision: 1,
      timeMs: 66,
      maxWidth: 720,
    });
    const k2 = buildTimelineFrameCacheKey({
      projectId: "p1",
      revision: 1,
      timeMs: 132,
      maxWidth: 720,
    });
    const k3 = buildTimelineFrameCacheKey({
      projectId: "p1",
      revision: 1,
      timeMs: 198,
      maxWidth: 720,
    });

    const uri0 = buildTimelineFrameUri({ projectId: "p1", revision: 1, timeMs: 0, maxWidth: 720 });
    expect(uri0).toBe("shitateya-media://localhost/timeline-frame/p1?timeMs=0&rev=1&maxWidth=720");

    expect(cache.get(k0)).toBeUndefined(); // miss #1
    cache.set(k0, uri0);
    cache.set(k1, "uri-1");
    cache.set(k2, "uri-2");
    expect(cache.size).toBe(3);

    // k0 へヒットアクセス → k0 が最新(MRU)に昇格し、k1 が最古(LRU)になる
    expect(cache.get(k0)).toBe(uri0); // hit #1
    expect(cache.keys()).toEqual([k1, k2, k0]);

    // 4 件目 k3 を格納 → k0 ではなく最古の k1 が退避される
    const evicted = cache.set(k3, "uri-3");
    expect(evicted.evictedKey).toBe(k1);
    expect(evicted.evictedValue).toBe("uri-1");
    expect(cache.has(k1)).toBe(false);
    expect(cache.has(k0)).toBe(true);
    expect(cache.has(k3)).toBe(true);

    const stats = cache.getStats();
    expect(stats.size).toBe(3);
    expect(stats.capacity).toBe(3);
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.evictions).toBe(1);
    expect(stats.hitRate).toBeCloseTo(0.5, 4);

    // 3. タイムライン改訂 (rev=2) で旧リビジョンフレームを一括失効
    const rev2Key = buildTimelineFrameCacheKey({
      projectId: "p1",
      revision: 2,
      timeMs: 0,
      maxWidth: 720,
    });
    cache.set(rev2Key, "uri-rev2");
    const removed = cache.invalidateStaleRevisions("p1", 2);
    expect(removed).toBe(2);
    expect(cache.keys()).toEqual([rev2Key]);
  });

  it("シナリオ 4: ProgramMonitor 実描画（ロード中・空・ギャップ・ダッキング減衰バッジ・music_only・Tauri crossOrigin 安全読込）", async () => {
    resetAudioMixerState();
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Monitor_Render_Scenario",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    // 1. タイムライン未読込（ロード中）のクリーンなプロ仕様表示
    const loadingHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(project, null),
      }),
    );
    expect(loadingHtml).toContain('data-monitor-state="loading"');
    expect(loadingHtml).toContain("タイムラインを読み込んでいます...");

    // 2. 空タイムライン表示
    const emptyTimeline = await client.getTimeline(project.id);
    const emptyHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(project, emptyTimeline, { playheadMs: 0, isPlaying: false }),
      }),
    );
    expect(emptyHtml).toContain('data-monitor-state="empty"');
    expect(emptyHtml).toContain("タイムラインが空です");

    // 3. 映像 + BGM + 現場音 + ダッキング構成を構築
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/scene_01.mp4", "/media/bgm.wav", "/media/voice.wav"],
    });
    const [videoAsset, bgmAsset, voiceAsset] = added.addedAssets;

    await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: videoAsset.id, durationMs: 5000 }],
      placementMode: "append",
    });
    await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_bgm",
      items: [{ assetId: bgmAsset.id, durationMs: 8000 }],
      placementMode: "append",
    });
    await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_ambient",
      items: [{ assetId: voiceAsset.id, durationMs: 3000 }],
      placementMode: "append",
      startMs: 1500,
    });
    const duckedTimeline = await client.upsertDuckingRule({
      projectId: project.id,
      rule: {
        id: "duck_monitor_ui",
        triggerTrackId: "a_ambient",
        targetTrackId: "a_bgm",
        attenuationDb: -14,
        attackMs: 100,
        releaseMs: 300,
        enabled: true,
      },
    });

    // 4. 映像クリップの無いギャップ区間 (6500ms) のクリーン表示
    const gapHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, duckedTimeline, {
          playheadMs: 6500,
          isPlaying: false,
        }),
      }),
    );
    expect(gapHtml).toContain('data-monitor-state="gap"');
    expect(gapHtml).toContain("現在のプレイヘッド位置に映像クリップはありません");

    // 5. ダッキング発動区間 (2500ms) で DUCK -14.0 dB バッジと連動メーターが描画される
    const duckingHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, duckedTimeline, {
          playheadMs: 2500,
          isPlaying: true,
        }),
      }),
    );
    expect(duckingHtml).toContain('data-testid="monitor-ducking-badge"');
    expect(duckingHtml).toContain("DUCK -14.0 dB");
    expect(duckingHtml).toContain('data-testid="monitor-audio-meter"');
    expect(duckingHtml).toContain('data-ducking-active="true"');

    // 6. music_only 切替時はダッキングバッジが消え、「音楽のみ」プリセット表示になる
    const musicOnlyTimeline = await client.setAudioMixPreset({
      projectId: project.id,
      preset: "music_only",
    });
    const musicOnlyHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, musicOnlyTimeline, {
          playheadMs: 2500,
          isPlaying: true,
        }),
      }),
    );
    expect(musicOnlyHtml).not.toContain('data-testid="monitor-ducking-badge"');
    expect(musicOnlyHtml).toContain('data-testid="monitor-mix-preset-badge"');
    expect(musicOnlyHtml).toContain("音楽のみ");
    expect(musicOnlyHtml).toContain('data-ducking-active="false"');

    // 7. Tauri モードでは crossOrigin="anonymous" 付き実フレーム <img> と LIVE FRAME バッジが描画される
    const tauriHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, duckedTimeline, {
          clientMode: "tauri",
          playheadMs: 2500,
          isPlaying: false,
        }),
      }),
    );
    expect(tauriHtml).toMatch(/<img[^>]*crossorigin="anonymous"/i);
    expect(tauriHtml).toContain("shitateya-media://localhost/timeline-frame/");
    expect(tauriHtml).toContain("LIVE FRAME");
  });
  it("シナリオ 5: AI エージェントが音だけ消音した動画クリップも、モニターと確認用静止画の描画対象に残る (Issue #60)", async () => {
    resetAudioMixerState();
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Muted_Clip_Monitor_Scenario",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/clip_a_red_440.mp4"],
    });
    const placed = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 3000 }],
      placementMode: "append",
    });
    // AI エージェントが MCP の set_clip_audio_mix で muted: true を付けた状態（Rust 側の実データと同じ形）
    const mutedTimeline = {
      ...placed,
      tracks: placed.tracks.map((track) =>
        track.id === "v1"
          ? { ...track, clips: track.clips.map((clip) => ({ ...clip, muted: true })) }
          : track,
      ),
    };
    const mutedClipId = mutedTimeline.tracks.find((t) => t.id === "v1")?.clips[0]?.id;
    expect(mutedClipId).toBeTruthy();

    const browserHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, mutedTimeline, {
          playheadMs: 1000,
          isPlaying: false,
        }),
      }),
    );
    expect(browserHtml).not.toContain('data-monitor-state="gap"');
    expect(browserHtml).not.toContain('data-testid="monitor-empty-state"');

    const tauriHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, mutedTimeline, {
          clientMode: "tauri",
          playheadMs: 1000,
          isPlaying: false,
        }),
      }),
    );
    expect(tauriHtml).toContain("shitateya-media://localhost/timeline-frame/");
    expect(tauriHtml).toContain("LIVE FRAME");

    // ブラウザ版でも、消音クリップを置いたタイムラインの確認用静止画に、そのクリップが描画対象として入る
    const mutedProject = await client.createProject({
      name: "Muted_Clip_Still_Scenario",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#141518" },
    });
    const sourceClip = placed.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(sourceClip).toBeTruthy();
    const withMutedClip = await client.addTimelineClip({
      projectId: mutedProject.id,
      trackId: "v1",
      clip: { ...(sourceClip as NonNullable<typeof sourceClip>), muted: true },
    } as unknown as Parameters<typeof client.addTimelineClip>[0]);
    const storedClip = withMutedClip.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(storedClip?.muted).toBe(true);
    const still = await client.renderTimelineFrame({
      projectId: mutedProject.id,
      timeMs: 1000,
      maxWidth: null,
    });
    expect(still.activeClipIds).toContain(storedClip?.id);

    // ブラウザ版のモニター描画でも、空のプレイヘッド表示ではなくクリップが描かれる
    const drawnTexts: string[] = [];
    // 描画命令を受け流す 2D コンテキスト（グラデーション等の戻り値も同じく受け流す）
    const inert: object = new Proxy(() => inert, {
      get: () => inert,
      apply: () => inert,
      set: () => true,
    });
    const fakeCtx = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "fillText") return (text: string) => drawnTexts.push(text);
          if (prop === "getImageData")
            return () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });
          if (prop === "measureText") return () => ({ width: 0 });
          return inert;
        },
        set: () => true,
      },
    );
    const fakeCanvas = {
      width: 1080,
      height: 1920,
      getContext: () => fakeCtx,
    } as unknown as HTMLCanvasElement;
    renderTimelineFrameToCanvas(fakeCanvas, withMutedClip, 1000, mutedProject, new Map(), null);
    expect(drawnTexts).not.toContain("プレイヘッド位置に映像クリップがありません");
  });

  it("シナリオ 6: Tauri モードのモニターは字幕を画面側で重ねず、書き出しと同じコア描画フレームを 1 つだけ出す (Issue #62)", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Subtitle_Monitor_Scenario",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#000000" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/vertical_bg.mp4"],
    });
    await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 4000 }],
      placementMode: "append",
    });
    const cueStyle = {
      fontFamily: "Noto Serif CJK JP",
      fontSize: 48,
      fontWeight: 700,
      colorHex: "#ffffff",
      outlineColorHex: "#000000",
      outlineWidth: 3,
      backgroundHex: "#000000",
      backgroundOpacity: 0.55,
      position: "bottom" as const,
      offsetX: 0,
      offsetY: -0.05,
      letterSpacing: 0,
      animation: "fade" as const,
    };
    await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: { id: "s1", startMs: 0, endMs: 4000, text: "今夜の主役は、\nあなた。", style: cueStyle },
    });
    const timeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: { id: "s2", startMs: 5000, endMs: 7000, text: "映像の無い時間の字幕", style: cueStyle },
    });

    // 1. 映像と字幕が重なる時刻: コアが字幕まで描いた実フレームだけを出し、画面側の字幕は重ねない
    const withVideoHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, timeline, {
          clientMode: "tauri",
          playheadMs: 2000,
          isPlaying: false,
        }),
      }),
    );
    expect(withVideoHtml).toContain("shitateya-media://localhost/timeline-frame/");
    expect(withVideoHtml).not.toContain("今夜の主役は");

    // 2. 映像の無い時刻でも、字幕があればコアの字幕入りフレームを取りに行く（字幕が消えない）
    const subtitleOnlyHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, timeline, {
          clientMode: "tauri",
          playheadMs: 6000,
          isPlaying: false,
        }),
      }),
    );
    expect(subtitleOnlyHtml).toContain("shitateya-media://localhost/timeline-frame/");
    expect(subtitleOnlyHtml).not.toContain("映像の無い時間の字幕");

    // 3. 映像も字幕も無い時刻は、これまでどおりギャップ表示（フレームは取りに行かない）
    const gapHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(added.project, timeline, {
          clientMode: "tauri",
          playheadMs: 4500,
          isPlaying: false,
        }),
      }),
    );
    expect(gapHtml).toContain('data-monitor-state="gap"');
    expect(gapHtml).not.toContain("shitateya-media://localhost/timeline-frame/");
  });

  it("シナリオ 7: 統一音声エンジン（SHAU チャンク再生・リミッター無し・重なりクリップ・永続ミキサー単一正本・音割れメーター）(Issue #81)", async () => {
    resetAudioMixerState();
    clearLiveEngineAudioMeter();

    // 1. バイナリ SHAU チャンクの往復デコードと音割れフラグ (peak > 1.0)
    const buildShauPacket = (
      frames: number,
      leftVal: number,
      rightVal: number,
      revision: number,
    ): ArrayBuffer => {
      const buf = new ArrayBuffer(32 + frames * 2 * 4);
      const view = new DataView(buf);
      view.setUint8(0, 0x53); // S
      view.setUint8(1, 0x48); // H
      view.setUint8(2, 0x41); // A
      view.setUint8(3, 0x55); // U
      view.setUint32(4, UNIFIED_AUDIO_SAMPLE_RATE, true);
      view.setUint32(8, 2, true);
      view.setUint32(12, frames, true);
      const peakL = Math.abs(leftVal);
      const peakR = Math.abs(rightVal);
      view.setFloat32(16, peakL, true);
      view.setFloat32(20, peakR, true);
      const clipping = peakL > 1.0 || peakR > 1.0 ? 1 : 0;
      view.setUint32(24, clipping | 2, true);
      view.setUint32(28, revision, true);
      for (let i = 0; i < frames; i += 1) {
        view.setFloat32(32 + i * 8, leftVal, true);
        view.setFloat32(32 + i * 8 + 4, rightVal, true);
      }
      return buf;
    };

    const hotPacket = parseTimelineAudioChunkBinary(buildShauPacket(4, 1.35, -0.8, 7));
    expect(hotPacket).not.toBeNull();
    expect(hotPacket?.sampleRate).toBe(48_000);
    expect(hotPacket?.channels).toBe(2);
    expect(hotPacket?.masterClipping).toBe(true);
    expect(hotPacket?.masterPeakLeft).toBeCloseTo(1.35, 3);
    expect(hotPacket?.left[0]).toBeCloseTo(1.35, 4);
    expect(hotPacket?.right[0]).toBeCloseTo(-0.8, 4);

    // 2. 統一音声エンジンはリミッター（DynamicsCompressor）を挿さず、SHAU チャンクをそのまま再生し、
    //    編集で revision が進んだら未再生チャンクを破棄して新しい revision を取りに行く
    const requestedUris: string[] = [];
    const scheduledRates: number[] = [];
    let compressorCalled = false;
    let meterSnapshot: LiveEngineAudioMeter | null = null;
    const makeParam = () => ({
      value: 0,
      setTargetAtTime(val: number) {
        this.value = val;
      },
    });
    const mockCtx = {
      state: "running",
      currentTime: 0,
      destination: { kind: "dest" },
      createGain: () => ({ gain: makeParam(), connect() {}, disconnect() {} }),
      createDynamicsCompressor: () => {
        compressorCalled = true;
        return { connect() {}, disconnect() {} };
      },
      createBuffer: (_ch: number, len: number, sr: number) => {
        const ch0 = new Float32Array(len);
        const ch1 = new Float32Array(len);
        return {
          sampleRate: sr,
          length: len,
          numberOfChannels: 2,
          getChannelData: (idx: number) => (idx === 0 ? ch0 : ch1),
        };
      },
      createBufferSource: () => {
        const node = {
          buffer: null,
          playbackRate: { value: 1 },
          onended: null as null | (() => void),
          connect() {},
          disconnect() {},
          start() {
            scheduledRates.push(node.playbackRate.value);
          },
          stop() {},
        };
        return node;
      },
      resume: async () => {},
      suspend: async () => {},
      close: async () => {},
    } as unknown as AudioContext;

    const engine = createTimelineWebAudioEngine({
      createAudioContext: () => mockCtx,
      fetchAudioChunk: async (uri) => {
        requestedUris.push(uri);
        const rev = uri.includes("rev=2") ? 2 : 1;
        return buildShauPacket(16, rev === 1 ? 1.25 : 0.4, 0.3, rev);
      },
      onMeterUpdate: (m) => {
        meterSnapshot = m;
      },
    });

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Unified_Audio_Scenario",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/clap_a.wav", "/media/cheer_b.wav"],
    });
    const baseTl = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_sfx",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 3000 }],
      placementMode: "append",
    });

    // 同じトラック上で重なる 2 本のクリップが両方 activeClips に入り、両方メーターへ加算される
    const overlapTimeline: TimelineSnapshotDto_Serialize = {
      ...baseTl,
      tracks: baseTl.tracks.map((track) =>
        track.id === "a_sfx"
          ? {
              ...track,
              clips: [
                track.clips[0],
                {
                  ...track.clips[0],
                  id: "clip_sfx_overlap",
                  name: "Cheer Overlap",
                  sourcePath: "/media/cheer_b.wav",
                  startMs: 500,
                  durationMs: 2000,
                },
              ],
            }
          : track,
      ),
    };
    const overlapEval = evaluateTimelineAudioMixAtMs({
      timeline: overlapTimeline,
      playheadMs: 1000,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(overlapEval.tracks.a_sfx.activeClips).toHaveLength(2);

    // 1x 再生 -> rev=1 の音割れチャンク (peak=1.25) を受信し、リミッターは生成されない
    engine.sync({
      evaluation: overlapEval,
      isPlaying: true,
      rate: 1,
      unifiedSource: {
        projectId: project.id,
        revision: 1,
        mixPreset: "full_mix",
        totalDurationMs: 4000,
        playheadMs: 1000,
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(compressorCalled).toBe(false);
    expect(requestedUris.some((u) => u.includes("rev=1") && u.includes("preset=full_mix"))).toBe(
      true,
    );
    expect(meterSnapshot).not.toBeNull();
    expect((meterSnapshot as LiveEngineAudioMeter | null)?.clipping).toBe(true);
    expect(scheduledRates.includes(1)).toBe(true);

    // 実チャンクのピークと音割れ状態が computeLiveAudioMeters のマスターへそのまま渡る
    const hotMeters = computeLiveAudioMeters({
      timeline: overlapTimeline,
      mediaAssets: added.project.mediaPool,
      playheadMs: 1000,
      isPlaying: true,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
      liveEngineMeter: meterSnapshot,
    });
    expect(hotMeters.master.clipping).toBe(true);

    // 再生中の編集（revision 1 -> 2）で即座に rev=2 のチャンクへ切り替わり、音割れが消える
    engine.sync({
      evaluation: overlapEval,
      isPlaying: true,
      rate: 2,
      unifiedSource: {
        projectId: project.id,
        revision: 2,
        mixPreset: "music_only",
        totalDurationMs: 4000,
        playheadMs: 1000,
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(requestedUris.some((u) => u.includes("rev=2") && u.includes("preset=music_only"))).toBe(
      true,
    );
    expect((meterSnapshot as LiveEngineAudioMeter | null)?.clipping).toBe(false);
    expect(scheduledRates.includes(2)).toBe(true);

    // 逆再生（rate = -1）では無音になりアクティブチャンクが消える
    engine.sync({
      evaluation: overlapEval,
      isPlaying: true,
      rate: -1,
      unifiedSource: {
        projectId: project.id,
        revision: 2,
        mixPreset: "music_only",
        totalDurationMs: 4000,
        playheadMs: 1000,
      },
    });
    expect(engine.getStatus().activeSourceCount).toBe(0);
    engine.dispose();

    // 3. シナリオ 3: ミキサーの一時上書きが確定後や AI 同期・別作品切替で残らず、
    //    マスター（聞く音量）だけは作品切替の影響を受けずに保たれる
    const bgmTrack = overlapTimeline.tracks.find((t) => t.id === "a_bgm");
    expect(bgmTrack).toBeDefined();
    if (!bgmTrack) throw new Error("a_bgm track must exist");
    setMixerMasterVolumeDb(-6);
    toggleMixerMasterMute();
    setMixerTrackVolumeDb("a_bgm", -12);
    setMixerTrackPan("a_bgm", 0.5);
    expect(resolveEffectiveTrackVolumeDb(bgmTrack, getAudioMixerState())).toBe(-12);
    expect(resolveEffectiveTrackPan("a_bgm", getAudioMixerState(), bgmTrack.pan)).toBe(0.5);

    // コミット後の一時上書き解除または AI 同期 / 別作品読込によるクリア
    clearMixerTrackOverride("a_bgm");
    const agentEditedTrack = { ...bgmTrack, gainDb: -4, pan: -0.25 };
    expect(resolveEffectiveTrackVolumeDb(agentEditedTrack, getAudioMixerState())).toBe(-4);
    expect(resolveEffectiveTrackPan("a_bgm", getAudioMixerState(), agentEditedTrack.pan)).toBe(
      -0.25,
    );

    // ドラッグ中の一時値が残っていても、別作品読込・AI 同期の clearProjectMixerOverrides() で一掃され、
    // マスター音量・マスターミュート（聞く音量）は維持される
    setMixerTrackVolumeDb("a_bgm", -20);
    clearProjectMixerOverrides();
    expect(resolveEffectiveTrackVolumeDb(agentEditedTrack, getAudioMixerState())).toBe(-4);
    expect(getAudioMixerState().masterVolumeDb).toBe(-6);
    expect(getAudioMixerState().masterMuted).toBe(true);

    // URI ビルダーの書式確認
    expect(
      buildTimelineAudioChunkUri({
        projectId: "proj_1",
        revision: 3,
        startFrame: 48_000,
        frames: 2_048,
        mixPreset: "voice_only",
      }),
    ).toBe(
      "shitateya-media://localhost/timeline-audio/proj_1?startFrame=48000&frames=2048&rev=3&preset=voice_only",
    );
  });

  it("シナリオ 8: 映像クリップ表示判定の単一正本（playbackEngine / ProgramMonitor / canvasRenderer / studioClient が Rust 正本と同一テーブルで一致）(Issue #78)", async () => {
    resetAudioMixerState();
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Visible_Clip_SSOT_Parity_Scenario",
      canvas: { width: 320, height: 180, fps: 30, backgroundHex: "#000000" },
    });

    await client.addTimelineTrack({
      projectId: project.id,
      id: "v3",
      kind: "video",
      name: "Video 3 (Hidden)",
    });
    await client.addTimelineTrack({
      projectId: project.id,
      id: "v4",
      kind: "video",
      name: "Video 4 (Muted)",
    });
    const v3Id = "v3";
    const v4Id = "v4";

    await client.setTrackState({
      projectId: project.id,
      trackId: v3Id,
      visible: false,
      muted: null,
      solo: null,
      volumeDb: null,
    });
    await client.setTrackState({
      projectId: project.id,
      trackId: v4Id,
      visible: true,
      muted: true,
      solo: null,
      volumeDb: null,
    });

    const baseClipTemplate = {
      sourceInMs: 0,
      transform: {
        cropX: 0,
        cropY: 0,
        cropWidth: 1,
        cropHeight: 1,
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
        vignette: 0,
      },
      keyframes: [],
      effects: [],
      volumeDb: 0,
    };

    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      clip: {
        ...baseClipTemplate,
        id: "clip_normal",
        name: "Normal Video",
        sourcePath: "/media/normal.png",
        startMs: 0,
        durationMs: 2000,
        transitionIn: null,
        muted: false,
      },
      placementMode: "exact",
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      clip: {
        ...baseClipTemplate,
        id: "clip_muted_dissolve",
        name: "Muted Video with Dissolve",
        sourcePath: "/media/muted_blue.png",
        startMs: 2000,
        durationMs: 2000,
        transitionIn: { kind: "cross_dissolve", durationMs: 600 },
        muted: true,
      },
      placementMode: "exact",
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: "v2",
      clip: {
        ...baseClipTemplate,
        id: "clip_overlay",
        name: "Overlay PiP",
        sourcePath: "/media/overlay_green.png",
        startMs: 1500,
        durationMs: 2000,
        transitionIn: null,
        muted: false,
      },
      placementMode: "exact",
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: v3Id,
      clip: {
        ...baseClipTemplate,
        id: "clip_hidden_track",
        name: "Hidden Track Clip",
        sourcePath: "/media/hidden_yellow.png",
        startMs: 0,
        durationMs: 4000,
        transitionIn: null,
        muted: false,
      },
      placementMode: "exact",
    });
    await client.addTimelineClip({
      projectId: project.id,
      trackId: v4Id,
      clip: {
        ...baseClipTemplate,
        id: "clip_muted_track",
        name: "Muted Track Clip",
        sourcePath: "/media/muted_track_purple.png",
        startMs: 0,
        durationMs: 4000,
        transitionIn: null,
        muted: false,
      },
      placementMode: "exact",
    });
    const timeline = await client.addTimelineClip({
      projectId: project.id,
      trackId: "a_bgm",
      clip: {
        ...baseClipTemplate,
        id: "clip_bgm",
        name: "BGM",
        sourcePath: "/media/bgm.wav",
        startMs: 0,
        durationMs: 4000,
        transitionIn: null,
        muted: false,
      },
      placementMode: "exact",
    });

    // 個別述語が Rust 正本と一致する
    const trackById = (id: string) => {
      const found = timeline.tracks.find((t) => t.id === id);
      if (!found) throw new Error(`missing track ${id}`);
      return found;
    };
    expect(isVisualTrackRenderable(trackById("v1"))).toBe(true);
    expect(isVisualTrackRenderable(trackById(v3Id))).toBe(false);
    expect(isVisualTrackRenderable(trackById(v4Id))).toBe(false);
    expect(isVisualTrackRenderable(trackById("a_bgm"))).toBe(false);
    expect(isSubtitleTrackRenderable(trackById("sub_1"))).toBe(true);
    expect(isSubtitleTrackRenderable(trackById("v1"))).toBe(false);

    const mutedClip = trackById("v1").clips.find((c) => c.id === "clip_muted_dissolve");
    expect(mutedClip).toBeDefined();
    if (mutedClip) {
      expect(isVisualClipRenderable(trackById("v1"), mutedClip)).toBe(true);
      expect(isVisualClipRenderable(trackById("v1"), { ...mutedClip, durationMs: 0 })).toBe(false);
      expect(isVisualClipRenderable(trackById("v1"), { ...mutedClip, sourcePath: "  " })).toBe(
        false,
      );
    }

    expect(
      collectRenderableVisualClips(timeline).map((entry) => [entry.clip.id, entry.videoTrackOrder]),
    ).toEqual([
      ["clip_normal", 0],
      ["clip_muted_dissolve", 0],
      ["clip_overlay", 1],
    ]);

    // Rust の visible_clip_ssot_scenarios.rs と完全同一のサンプリングテーブル
    const table: Array<[number, string[]]> = [
      [0, ["clip_normal"]],
      [1000, ["clip_normal"]],
      [1499, ["clip_normal"]],
      [1500, ["clip_normal", "clip_overlay"]],
      [1700, ["clip_normal", "clip_overlay"]],
      [1999, ["clip_normal", "clip_overlay"]],
      [2000, ["clip_normal", "clip_muted_dissolve", "clip_overlay"]],
      [2300, ["clip_normal", "clip_muted_dissolve", "clip_overlay"]],
      [2599, ["clip_normal", "clip_muted_dissolve", "clip_overlay"]],
      [2600, ["clip_muted_dissolve", "clip_overlay"]],
      [2800, ["clip_muted_dissolve", "clip_overlay"]],
      [3499, ["clip_muted_dissolve", "clip_overlay"]],
      [3500, ["clip_muted_dissolve"]],
      [3600, ["clip_muted_dissolve"]],
      [3999, ["clip_muted_dissolve"]],
      [4000, []],
      [4500, []],
    ];

    // Loaded image map を使って renderTimelineFrameToCanvas の実描画順 (奥→手前) を観測する
    const loadedImages = new Map<string, HTMLImageElement>();
    for (const src of [
      "/media/normal.png",
      "/media/muted_blue.png",
      "/media/overlay_green.png",
      "/media/hidden_yellow.png",
      "/media/muted_track_purple.png",
    ]) {
      loadedImages.set(src, {
        complete: true,
        naturalWidth: 320,
        naturalHeight: 180,
        src,
      } as unknown as HTMLImageElement);
    }
    const clipIdBySource = new Map<string, string>([
      ["/media/normal.png", "clip_normal"],
      ["/media/muted_blue.png", "clip_muted_dissolve"],
      ["/media/overlay_green.png", "clip_overlay"],
      ["/media/hidden_yellow.png", "clip_hidden_track"],
      ["/media/muted_track_purple.png", "clip_muted_track"],
    ]);

    for (const [timeMs, expectedIds] of table) {
      // 1. playbackEngine の単一正本ミラー
      const resolved = resolveVisibleVisualClipsAt(timeline, timeMs).map((entry) => entry.clip.id);
      expect(resolved, `resolveVisibleVisualClipsAt(${timeMs})`).toEqual(expectedIds);

      // 2. studioClient のブラウザ版確認用静止画
      const still = await client.renderTimelineFrame({
        projectId: project.id,
        timeMs,
        maxWidth: null,
      });
      expect(still.activeClipIds, `studioClient.renderTimelineFrame(${timeMs})`).toEqual(
        expectedIds,
      );

      // 3. canvasRenderer の簡易描画で描かれたクリップの順序（非表示トラックや逆順描画の退行を検知）
      const drawnIds: string[] = [];
      const inert: object = new Proxy(() => inert, {
        get: () => inert,
        apply: () => inert,
        set: () => true,
      });
      const fakeCtx = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === "drawImage") {
              return (img: { src?: string }) => {
                const cid = img?.src ? clipIdBySource.get(img.src) : undefined;
                if (cid) drawnIds.push(cid);
              };
            }
            if (prop === "getImageData") {
              return () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });
            }
            if (prop === "measureText") return () => ({ width: 0 });
            return inert;
          },
          set: () => true,
        },
      );
      const fakeCanvas = {
        width: 320,
        height: 180,
        getContext: () => fakeCtx,
      } as unknown as HTMLCanvasElement;
      renderTimelineFrameToCanvas(fakeCanvas, timeline, timeMs, project, loadedImages, null);
      expect(drawnIds, `renderTimelineFrameToCanvas(${timeMs})`).toEqual(expectedIds);
    }

    // 4. ProgramMonitor が消音クリップ単独区間 (3600ms) で映り続け、終端 (4000ms) で gap になること
    const mutedSoloHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(project, timeline, {
          playheadMs: 3600,
          isPlaying: false,
        }),
      }),
    );
    expect(mutedSoloHtml).not.toContain('data-monitor-state="gap"');

    const endBoundaryHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMonitorStudioStub(project, timeline, {
          playheadMs: 4000,
          isPlaying: false,
        }),
      }),
    );
    expect(endBoundaryHtml).toContain('data-monitor-state="gap"');
  });
});
