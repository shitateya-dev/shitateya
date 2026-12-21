import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  commitCompiledMulticamClipsToClient,
  type StudioStateController,
} from "../app/useStudioState";
import { getRecoveryState, resetRecoveryStore } from "../features/recovery/recoveryStore";
import { createMulticamSwitcherActions } from "../features/timeline/MulticamSwitcherPanel";
import { monitorSafeZoneActions } from "../features/timeline/monitorSafeZoneStore";
import type { CompiledMulticamTimelineClip } from "../features/timeline/multicamEngine";
import {
  computeMulticamTotalDurationMs,
  getMulticamStorageKey,
  multicamStoreActions,
  resolveMulticamProjectState,
  resolveMulticamWaveformMsPerBin,
} from "../features/timeline/multicamStore";
import { executeMonitorMulticamCommit, ProgramMonitor } from "../features/timeline/ProgramMonitor";
import { resetAudioMixerState } from "../features/timeline/playbackEngine";
import type {
  MediaAssetDto_Serialize,
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildSyntheticWaveformEnvelope(
  binCount: number,
  msPerBin: number,
  events: readonly { readonly centerMs: number; readonly widthMs: number; readonly amp: number }[],
  noiseSeed = 0,
): number[] {
  const peaks: number[] = new Array(binCount).fill(0);
  for (let i = 0; i < binCount; i += 1) {
    const tMs = i * msPerBin;
    let value = 0.02;
    for (const ev of events) {
      const dist = (tMs - ev.centerMs) / Math.max(1, ev.widthMs);
      value += ev.amp * Math.exp(-0.5 * dist * dist);
    }
    if (noiseSeed !== 0) {
      value += Math.sin(i * 12.9898 + noiseSeed * 78.233) * 0.015;
    }
    peaks[i] = Math.max(0, Math.min(1, value));
  }
  return peaks;
}

function buildOffsetCameraWaveform(
  binCount: number,
  msPerBin: number,
  events: readonly { readonly centerMs: number; readonly widthMs: number; readonly amp: number }[],
  offsetMs: number,
  noiseSeed: number,
): number[] {
  return buildSyntheticWaveformEnvelope(
    binCount,
    msPerBin,
    events.map((ev) => ({ ...ev, centerMs: ev.centerMs - offsetMs })),
    noiseSeed,
  );
}

const STUDIO_CLAP_EVENTS = [
  { centerMs: 800, widthMs: 30, amp: 0.94 },
  { centerMs: 1750, widthMs: 110, amp: 0.62 },
  { centerMs: 2800, widthMs: 85, amp: 0.78 },
  { centerMs: 4100, widthMs: 130, amp: 0.66 },
  { centerMs: 5200, widthMs: 75, amp: 0.85 },
] as const;

function installMockLocalStorage(): Map<string, string> {
  const backing = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.has(key) ? (backing.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, value);
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: mockStorage,
  });
  return backing;
}

function buildMonitorStudioStub(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.12",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
    density: "desktop",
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

async function createThreeCameraProjectFixture() {
  const client = createBrowserStudioClient();
  const created = await client.createProject({
    name: "対談マルチカム収録",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const added = await client.addMediaAssets({
    projectId: created.id,
    paths: [
      "/studio/cam1_front.mp4",
      "/studio/cam2_close.mp4",
      "/studio/cam3_hand.mp4",
      "/studio/slide_overlay.png",
      "/studio/bgm_track.mp3",
    ],
  });

  // 実録音相当の波形ピーク（Cam1 基準、Cam2 は +400ms 遅れ、Cam3 は -250ms 先行）
  const msPerBin = 10;
  const binCount = 600; // 6000ms
  const refPeaks = buildSyntheticWaveformEnvelope(binCount, msPerBin, STUDIO_CLAP_EVENTS, 1);
  const cam2Peaks = buildOffsetCameraWaveform(binCount, msPerBin, STUDIO_CLAP_EVENTS, 400, 2);
  const cam3Peaks = buildOffsetCameraWaveform(binCount, msPerBin, STUDIO_CLAP_EVENTS, -250, 3);

  const enrichedMediaPool: MediaAssetDto_Serialize[] = added.project.mediaPool.map((asset) => {
    if (asset.name === "cam1_front.mp4") {
      return { ...asset, durationMs: 6000, waveformPeaks: refPeaks };
    }
    if (asset.name === "cam2_close.mp4") {
      return { ...asset, durationMs: 6000, waveformPeaks: cam2Peaks };
    }
    if (asset.name === "cam3_hand.mp4") {
      return { ...asset, durationMs: 6000, waveformPeaks: cam3Peaks };
    }
    if (asset.name === "slide_overlay.png") {
      return { ...asset, durationMs: 5000, waveformPeaks: [] };
    }
    return asset;
  });

  const project: ProjectSnapshotDto_Serialize = {
    ...added.project,
    mediaPool: enrichedMediaPool,
  };
  const timeline = await client.getTimeline(project.id);
  return { client, project, timeline };
}

describe("Issue #214 Part 2: ProgramMonitor マルチカム切替モード統合シナリオ", () => {
  beforeEach(() => {
    installMockLocalStorage();
    resetAudioMixerState();
    monitorSafeZoneActions.reset();
    multicamStoreActions.reset();
    resetRecoveryStore();
  });

  afterEach(() => {
    multicamStoreActions.reset();
    monitorSafeZoneActions.reset();
    resetRecoveryStore();
  });

  it("シナリオ 1: ProgramMonitor の「マルチカム」切替で実プロジェクト素材入りの 2×2 スイッチャーが開き、標準モニター操作を壊さず「モニター」へ即復帰できる", async () => {
    const { project, timeline } = await createThreeCameraProjectFixture();
    const studio = buildMonitorStudioStub(project, timeline, { playheadMs: 1200 });

    // 1. 初期状態は標準プログラムモニター（マルチカム切替ボタンがヘッダーに収まる）
    const programHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(programHtml).toContain('data-view-mode="program"');
    expect(programHtml).toContain('data-testid="monitor-view-mode-switcher"');
    expect(programHtml).toContain('data-testid="monitor-view-mode-program"');
    expect(programHtml).toContain('data-testid="monitor-view-mode-multicam"');
    expect(programHtml).toContain("モニター");
    expect(programHtml).toContain("マルチカム");
    expect(programHtml).toContain('data-testid="monitor-stage"');
    expect(programHtml).not.toContain('data-testid="multicam-switcher-panel"');

    // 2. 「マルチカム」へ切り替え -> 2×2 スイッチャーが実プロジェクト素材で自動構成される
    multicamStoreActions.setViewMode("multicam", project.id, project.mediaPool, project.name);
    const multicamHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));

    expect(multicamHtml).toContain('data-view-mode="multicam"');
    expect(multicamHtml).toContain('data-testid="monitor-multicam-viewport"');
    expect(multicamHtml).toContain('data-testid="multicam-switcher-panel"');
    expect(multicamHtml).toContain('data-testid="multicam-angle-card-1"');
    expect(multicamHtml).toContain('data-testid="multicam-angle-card-2"');
    expect(multicamHtml).toContain('data-testid="multicam-angle-card-3"');
    expect(multicamHtml).toContain('data-testid="multicam-angle-card-4"');
    // 動画3本 + 画像1枚が自動割当され、音声専用 bgm_track.mp3 はアングル候補に含まれない
    expect(multicamHtml).toContain("cam1_front.mp4");
    expect(multicamHtml).toContain("cam2_close.mp4");
    expect(multicamHtml).toContain("cam3_hand.mp4");
    expect(multicamHtml).toContain("slide_overlay.png");
    expect(multicamHtml).not.toContain("bgm_track.mp3");
    // 各カメラ枠にプロジェクト素材切替セレクトが表示される
    expect(multicamHtml).toContain('data-testid="multicam-angle-asset-select-1"');
    expect(multicamHtml).toContain('data-testid="multicam-angle-asset-select-4"');
    // 標準モニターのヘッダー・トランスポート操作バー（比率・解像度・安全枠・再生・シャトル・音量メーター）が壊れていない
    expect(multicamHtml).toContain('aria-label="モニター比率プリセット"');
    expect(multicamHtml).toContain('aria-label="プレビュー解像度"');
    expect(multicamHtml).toContain('data-testid="monitor-safe-zone-toggle"');
    expect(multicamHtml).toContain('aria-label="再生"');
    expect(multicamHtml).toContain('aria-label="シャトル再生速度"');
    expect(multicamHtml).toContain('data-testid="monitor-audio-meter"');

    // 3. CAM 4 を未割当にして 3 カメラ構成へ変更し、「モニター」へ復帰 -> 標準モニターへ即時復帰しつつ 3 カメラ構成を保持
    multicamStoreActions.assignAngleAsset(4, null, project.mediaPool, project.id, project.name);
    multicamStoreActions.setViewMode("program", project.id, project.mediaPool, project.name);

    const restoredProgramHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(restoredProgramHtml).toContain('data-view-mode="program"');
    expect(restoredProgramHtml).toContain('data-testid="monitor-stage"');
    expect(restoredProgramHtml).not.toContain('data-testid="multicam-switcher-panel"');

    // 再度「マルチカム」へ戻すと、先ほどの 3 カメラ構成がそのまま保持されている
    multicamStoreActions.setViewMode("multicam", project.id, project.mediaPool, project.name);
    const reopenedMulticamHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(reopenedMulticamHtml).toContain('data-testid="multicam-angle-card-3"');
    expect(reopenedMulticamHtml).toContain('data-testid="multicam-angle-empty-4"');
    expect(reopenedMulticamHtml).toContain('data-testid="multicam-angle-asset-select-4"');
  });

  it("シナリオ 2: 波形自動同期・複数プレイヘッド位置でのライブカット割り・「タイムラインへ確定配置」で正確な sourceInMs/sourceOutMs の実クリップがトラックへ配置され、モード切替・再読込をまたいで永続化される", async () => {
    const { client, project, timeline: initialTimeline } = await createThreeCameraProjectFixture();
    let currentTimeline = initialTimeline;
    let currentPlayheadMs = 0;

    // 3 カメラ構成をマルチカムモードで開く
    multicamStoreActions.setViewMode("multicam", project.id, project.mediaPool, project.name);
    multicamStoreActions.assignAngleAsset(4, null, project.mediaPool, project.id, project.name);

    const resolveGroup = () =>
      resolveMulticamProjectState(
        multicamStoreActions.setActiveProject(project.id, project.mediaPool, project.name),
        project.id,
        project.mediaPool,
        project.name,
      ).group;

    // 実クライアントへ確定配置する studio コントローラーを用意
    const commitSpy = vi.fn(
      async (
        clips: readonly CompiledMulticamTimelineClip[],
        options?: { readonly trackId?: string | null },
      ) => {
        const result = await commitCompiledMulticamClipsToClient({
          client,
          project,
          timeline: currentTimeline,
          clips,
          targetTrackId: options?.trackId ?? "v1",
        });
        if (!result) return 0;
        currentTimeline = result.timeline;
        return result.placedClipIds.length;
      },
    );

    const makeStudio = () =>
      buildMonitorStudioStub(project, currentTimeline, {
        playheadMs: currentPlayheadMs,
        commitMulticamClips: commitSpy,
      });

    // 1. 波形自動同期を実行 -> Cam2 (+400ms), Cam3 (-250ms) が ±10ms 以内で同期される
    const initialGroup = resolveGroup();
    const totalDurationMs = computeMulticamTotalDurationMs(
      initialGroup,
      currentTimeline.totalDurationMs,
    );
    expect(totalDurationMs).toBe(6000);
    const msPerBin = resolveMulticamWaveformMsPerBin(initialGroup);
    expect(msPerBin).toBe(10);

    let capturedCompiled: CompiledMulticamTimelineClip[] = [];
    const buildActions = () => {
      const group = resolveGroup();
      return createMulticamSwitcherActions({
        group,
        playheadMs: currentPlayheadMs,
        totalDurationMs,
        targetTrackId: "v1",
        waveformMsPerBin: msPerBin,
        onChangeGroup: (nextGroup) => {
          multicamStoreActions.setGroup(nextGroup, project.id);
        },
        onCommitClips: (clips) => {
          capturedCompiled = clips;
        },
      });
    };

    const syncResult = buildActions().runWaveformAutoSync();
    expect(syncResult.estimates.cam2.confidence).toBeGreaterThan(0.85);
    expect(syncResult.estimates.cam3.confidence).toBeGreaterThan(0.85);
    const cam2Offset = resolveGroup().angles[1].syncOffsetMs;
    const cam3Offset = resolveGroup().angles[2].syncOffsetMs;
    expect(Math.abs(cam2Offset - 400)).toBeLessThanOrEqual(10);
    expect(Math.abs(cam3Offset - -250)).toBeLessThanOrEqual(10);

    // 2. プレイヘッドを進めながらライブカット割り: 0ms→Cam1 / 2000ms→Cam2 / 4200ms→Cam3、音声は Cam1 固定
    currentPlayheadMs = 2000;
    buildActions().switchAngleByIndex(2);
    currentPlayheadMs = 4200;
    buildActions().switchAngleByIndex(3);
    buildActions().setAudioMode("lock_cam1");

    // 3. 「モニター」へ切り替えて戻してもカット割り・同期オフセット・音声モードが一切失われない
    multicamStoreActions.setViewMode("program", project.id, project.mediaPool, project.name);
    const programMidHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: makeStudio() }),
    );
    expect(programMidHtml).toContain('data-view-mode="program"');

    multicamStoreActions.setViewMode("multicam", project.id, project.mediaPool, project.name);
    const multicamCutHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: makeStudio() }),
    );
    expect(multicamCutHtml).toContain("LIVE CAM 3");
    expect(multicamCutHtml).toContain("3 区間");
    expect(multicamCutHtml).toContain("タイムラインへ確定配置");

    // 4. 「タイムラインへ確定配置」を実行 -> 実トラック v1 へ正確な sourceInMs / sourceOutMs の 3 クリップが配置される
    const compiled = buildActions().commitToTimeline();
    expect(capturedCompiled).toHaveLength(3);
    expect(compiled[0]).toMatchObject({
      startMs: 0,
      endMs: 2000,
      sourceInMs: 0,
      sourceOutMs: 2000,
      audioMuted: false,
    });
    expect(compiled[1]).toMatchObject({
      startMs: 2000,
      endMs: 4200,
      sourceInMs: 2000 - cam2Offset,
      sourceOutMs: 4200 - cam2Offset,
      audioMuted: true,
    });
    expect(compiled[2]).toMatchObject({
      startMs: 4200,
      endMs: 6000,
      sourceInMs: 4200 - cam3Offset,
      sourceOutMs: 6000, // angle.durationMs=6000 で安全クランプ
      audioMuted: true,
    });

    const placedCount = await executeMonitorMulticamCommit({
      studio: makeStudio(),
      clips: compiled,
      trackId: "v1",
      trackLabel: "V1 メイン映像",
    });

    expect(placedCount).toBe(3);
    expect(commitSpy).toHaveBeenCalledTimes(1);

    // 実 TimelineSnapshotDto_Serialize 上の V1 トラックに 3 クリップが隙間なく確定配置されている
    const v1Track = currentTimeline.tracks.find((track) => track.id === "v1");
    expect(v1Track?.clips).toHaveLength(3);
    expect(v1Track?.clips[0]).toMatchObject({
      sourcePath: "/studio/cam1_front.mp4",
      startMs: 0,
      durationMs: 2000,
      sourceInMs: 0,
      muted: false,
    });
    expect(v1Track?.clips[1]).toMatchObject({
      sourcePath: "/studio/cam2_close.mp4",
      startMs: 2000,
      durationMs: 2200,
      sourceInMs: 2000 - cam2Offset,
      muted: true,
    });
    expect(v1Track?.clips[2]).toMatchObject({
      sourcePath: "/studio/cam3_hand.mp4",
      startMs: 4200,
      durationMs: 1800,
      sourceInMs: 4200 - cam3Offset,
      muted: true,
    });
    expect(currentTimeline.totalDurationMs).toBe(6000);

    // 成功トースト通知が発行されている
    const toasts = getRecoveryState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].severity).toBe("success");
    expect(toasts[0].title).toContain("マルチカム");
    expect(toasts[0].message).toContain("3 クリップ");

    // 5. localStorage へプロジェクト単位で永続化され、再読込後も完全復元＋別プロジェクトとは隔離される
    const storageRaw = globalThis.localStorage.getItem(getMulticamStorageKey(project.id));
    expect(storageRaw).toBeTruthy();

    multicamStoreActions.reset({ projectId: project.id, clearStorage: false });
    const rehydrated = multicamStoreActions.hydrateFromStorage(project.id);
    expect(rehydrated.viewMode).toBe("multicam");
    expect(rehydrated.group?.angles).toHaveLength(3);
    expect(rehydrated.group?.angles[1].syncOffsetMs).toBe(cam2Offset);
    expect(rehydrated.group?.angles[2].syncOffsetMs).toBe(cam3Offset);
    expect(rehydrated.group?.cuts).toHaveLength(3);
    expect(rehydrated.group?.audioMode).toBe("lock_cam1");

    // 別プロジェクトには影響しない（プロジェクト単位の隔離）
    const otherState = resolveMulticamProjectState(
      rehydrated,
      "other_project_isolated",
      [],
      "別プロジェクト",
    );
    expect(otherState.viewMode).toBe("program");
    expect(otherState.group.angles).toHaveLength(0);
  });
});
