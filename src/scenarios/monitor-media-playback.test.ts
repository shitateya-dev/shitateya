import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { renderTimelineFrameToCanvas } from "../app/canvasRenderer";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import {
  buildTimelineFrameCacheKey,
  buildTimelineFrameUri,
  computeLiveAudioMeters,
  createTimelineWebAudioEngine,
  evaluateTimelineAudioMixAtMs,
  evaluateTrackDuckingAtMs,
  FrameLruCache,
  INITIAL_AUDIO_MIXER_STATE,
  MIN_MIXER_DB,
  planLookaheadFrameTimesMs,
  resetAudioMixerState,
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
    // 1. 再生方向・シャトル速度・ループ境界に応じた先読みタイムスタンプ計画
    const forward1x = planLookaheadFrameTimesMs({
      currentTimeMs: 1000,
      fps: 30,
      totalDurationMs: 5000,
      isPlaying: true,
      rate: 1,
      loopPlayback: false,
      lookaheadCount: 4,
    });
    expect(forward1x).toEqual([990, 1056, 1122, 1188, 1254]);

    const reverse1x = planLookaheadFrameTimesMs({
      currentTimeMs: 1000,
      fps: 30,
      totalDurationMs: 5000,
      isPlaying: true,
      rate: -1,
      loopPlayback: false,
      lookaheadCount: 3,
    });
    expect(reverse1x).toEqual([990, 924, 858, 792]);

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
    expect(loopWrap[0]).toBe(4950);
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
      colorHex: "#ffffff",
      outlineColorHex: "#000000",
      outlineWidth: 3,
      backgroundHex: "#000000",
      backgroundOpacity: 0.55,
      position: "bottom" as const,
      offsetX: 0,
      offsetY: -0.05,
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
});
