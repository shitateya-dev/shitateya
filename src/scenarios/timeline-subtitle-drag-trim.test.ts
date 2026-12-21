import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import { resetAudioMixerState } from "../features/timeline/playbackEngine";
import { resetProEditsState } from "../features/timeline/proEditsStore";
import {
  collectSubtitleSnapPoints,
  computeSubtitleCueMove,
  computeSubtitleCueTrimLeft,
  computeSubtitleCueTrimRight,
  MIN_SUBTITLE_CUE_DURATION_MS,
  splitSubtitleCueAtTime,
  timelineEditingStoreActions,
} from "../features/timeline/timelineEditingMath";
import type {
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockStudio(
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
      version: "0.0.8",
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
    playheadMs: 2500,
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
    selectedTrackId: "sub_1",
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

async function createSubtitleTimelineFixture() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Subtitle_Direct_Drag_Trim_Scenario",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });

  const added = await client.addMediaAssets({
    projectId: project.id,
    paths: ["/media/talk_scene.mp4", "/media/bgm_loop.wav"],
  });
  const [videoAsset, bgmAsset] = added.addedAssets;

  let timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v1",
    items: [{ assetId: videoAsset.id, durationMs: 4000 }],
    placementMode: "append",
  });
  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_bgm",
    items: [{ assetId: bgmAsset.id, durationMs: 8000 }],
    placementMode: "append",
  });

  const cueMain: SubtitleCueDto = {
    id: "cue_main",
    startMs: 1000,
    endMs: 3000,
    text: "今日は晴れています。明日は雨の予報です。",
    style: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Noto Sans JP", fontSize: 46 },
  };
  const cueNext: SubtitleCueDto = {
    id: "cue_next",
    startMs: 5000,
    endMs: 7500,
    text: "1行目のテロップ\n2行目のテロップ",
    style: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Noto Sans JP", fontSize: 46 },
  };

  await client.upsertSubtitleCue({ projectId: project.id, trackId: "sub_1", cue: cueMain });
  timeline = await client.upsertSubtitleCue({
    projectId: project.id,
    trackId: "sub_1",
    cue: cueNext,
  });

  return {
    client,
    project: added.project,
    timeline,
    cueMain,
    cueNext,
    videoClipId: timeline.tracks.find((t) => t.id === "v1")?.clips[0]?.id ?? "",
    bgmClipId: timeline.tracks.find((t) => t.id === "a_bgm")?.clips[0]?.id ?? "",
  };
}

describe("Issue #129: タイムライン上の字幕バー直接ドラッグ移動・左右端トリム・ブレード分割 シナリオ", () => {
  afterEach(() => {
    timelineEditingStoreActions.resetTimelineEditingSession();
    resetAudioMixerState();
    resetProEditsState();
  });

  it("シナリオ 1: 字幕バーをドラッグ移動するとプレイヘッドや隣接クリップ・他字幕端へマグネットスナップし、0ms 未満へはクランプされる", async () => {
    const { client, project, timeline, cueMain } = await createSubtitleTimelineFixture();

    // 自分自身の開始/終了点 (1000, 3000) はスナップ候補から除外され、プレイヘッド・映像クリップ端・他字幕端が含まれる
    const snapPoints = collectSubtitleSnapPoints(timeline, 2500, [6200], cueMain.id);
    expect(snapPoints).toContain(0);
    expect(snapPoints).toContain(2500); // プレイヘッド
    expect(snapPoints).toContain(4000); // 映像クリップ終端
    expect(snapPoints).toContain(5000); // 後続字幕の開始点
    expect(snapPoints).toContain(6200); // マーカー等の追加スナップ点
    expect(snapPoints).not.toContain(1000);
    expect(snapPoints).not.toContain(3000);

    // 1. 開始端がプレイヘッド (2500ms) 近傍に入るとスナップし、尺 (2000ms) は保たれる
    const snappedToPlayhead = computeSubtitleCueMove({
      origStartMs: cueMain.startMs,
      origEndMs: cueMain.endMs,
      deltaMs: 1440, // rawStart = 2440ms -> 2500ms へスナップ
      snapPointsMs: snapPoints,
      snapEnabled: true,
      snapThresholdMs: 120,
    });
    expect(snappedToPlayhead).toEqual({
      startMs: 2500,
      endMs: 4500,
      durationMs: 2000,
      snapGuideMs: 2500,
    });

    // 2. 終端が後続字幕の開始点 (5000ms) 近傍に入ると終端基準でぴったり吸着する
    const snappedEndToNextCue = computeSubtitleCueMove({
      origStartMs: cueMain.startMs,
      origEndMs: cueMain.endMs,
      deltaMs: 1940, // rawStart = 2940ms, rawEnd = 4940ms -> end=5000ms へスナップ
      snapPointsMs: snapPoints,
      snapEnabled: true,
      snapThresholdMs: 120,
    });
    expect(snappedEndToNextCue).toEqual({
      startMs: 3000,
      endMs: 5000,
      durationMs: 2000,
      snapGuideMs: 5000,
    });

    // 3. 左端方向へ大きくドラッグしても 0ms 未満にならず尺を維持する
    const clampedToZero = computeSubtitleCueMove({
      origStartMs: cueMain.startMs,
      origEndMs: cueMain.endMs,
      deltaMs: -3500,
      snapPointsMs: snapPoints,
      snapEnabled: false,
    });
    expect(clampedToZero).toEqual({
      startMs: 0,
      endMs: 2000,
      durationMs: 2000,
      snapGuideMs: null,
    });

    // 4. スナップ結果で upsertSubtitleCue するとタイムラインと保存再読込に反映される
    const updatedTimeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        ...cueMain,
        startMs: snappedEndToNextCue.startMs,
        endMs: snappedEndToNextCue.endMs,
      },
    });
    const persisted = updatedTimeline.tracks
      .find((t) => t.id === "sub_1")
      ?.subtitleCues.find((c) => c.id === cueMain.id);
    expect(persisted).toMatchObject({ startMs: 3000, endMs: 5000 });
  });

  it("シナリオ 2: 字幕バーの左端・右端リサイズハンドルをドラッグすると開始/終了時刻が直接トリムされ、200ms 最小尺ガードが働く", async () => {
    const { client, project, timeline, cueMain } = await createSubtitleTimelineFixture();
    const snapPoints = collectSubtitleSnapPoints(timeline, 2500, [], cueMain.id);

    // 1. 左端トリム: 大きく右へ縮めても endMs - 200ms 以上には縮まらない
    const leftClampedMin = computeSubtitleCueTrimLeft({
      origStartMs: cueMain.startMs,
      origEndMs: cueMain.endMs,
      deltaMs: 5000,
      minDurationMs: MIN_SUBTITLE_CUE_DURATION_MS,
      snapPointsMs: snapPoints,
      snapEnabled: false,
    });
    expect(leftClampedMin).toEqual({
      startMs: 2800,
      endMs: 3000,
      durationMs: 200,
      snapGuideMs: null,
    });

    // 2. 左端トリム: 0ms より左へ伸ばしても 0ms でクランプされる
    const leftClampedZero = computeSubtitleCueTrimLeft({
      origStartMs: cueMain.startMs,
      origEndMs: cueMain.endMs,
      deltaMs: -2500,
      minDurationMs: MIN_SUBTITLE_CUE_DURATION_MS,
      snapPointsMs: snapPoints,
      snapEnabled: false,
    });
    expect(leftClampedZero).toEqual({
      startMs: 0,
      endMs: 3000,
      durationMs: 3000,
      snapGuideMs: null,
    });

    // 3. 左端トリム: プレイヘッド (2500ms) 近傍へスナップする
    const leftSnapped = computeSubtitleCueTrimLeft({
      origStartMs: cueMain.startMs,
      origEndMs: cueMain.endMs,
      deltaMs: 1450, // rawStart = 2450ms -> 2500ms へスナップ
      minDurationMs: MIN_SUBTITLE_CUE_DURATION_MS,
      snapPointsMs: snapPoints,
      snapEnabled: true,
      snapThresholdMs: 120,
    });
    expect(leftSnapped).toEqual({
      startMs: 2500,
      endMs: 3000,
      durationMs: 500,
      snapGuideMs: 2500,
    });

    // 4. 右端トリム: 左へ大きく縮めても startMs + 200ms 未満には縮まらない
    const rightClampedMin = computeSubtitleCueTrimRight({
      origStartMs: cueMain.startMs,
      origEndMs: cueMain.endMs,
      deltaMs: -4000,
      minDurationMs: MIN_SUBTITLE_CUE_DURATION_MS,
      snapPointsMs: snapPoints,
      snapEnabled: false,
    });
    expect(rightClampedMin).toEqual({
      startMs: 1000,
      endMs: 1200,
      durationMs: 200,
      snapGuideMs: null,
    });

    // 5. 右端トリム: 映像クリップ終端 (4000ms) 近傍へ伸ばすとスナップする
    const rightSnapped = computeSubtitleCueTrimRight({
      origStartMs: cueMain.startMs,
      origEndMs: cueMain.endMs,
      deltaMs: 950, // rawEnd = 3950ms -> 4000ms へスナップ
      minDurationMs: MIN_SUBTITLE_CUE_DURATION_MS,
      snapPointsMs: snapPoints,
      snapEnabled: true,
      snapThresholdMs: 120,
    });
    expect(rightSnapped).toEqual({
      startMs: 1000,
      endMs: 4000,
      durationMs: 3000,
      snapGuideMs: 4000,
    });

    const trimmedTimeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        ...cueMain,
        startMs: leftSnapped.startMs,
        endMs: rightSnapped.endMs,
      },
    });
    const saved = trimmedTimeline.tracks
      .find((t) => t.id === "sub_1")
      ?.subtitleCues.find((c) => c.id === cueMain.id);
    expect(saved).toMatchObject({ startMs: 2500, endMs: 4000 });
  });

  it("シナリオ 3: ブレードツールで字幕バーの任意位置をクリックすると前後 2 件に分割され、最小尺ガードと重複 ID 回避が機能する", async () => {
    const { client, project, cueMain, cueNext } = await createSubtitleTimelineFixture();

    // 1. 句読点を含む日本語テロップの中央で分割すると「。」の区切りで自然に前後 2 分割される
    const sentenceSplit = splitSubtitleCueAtTime(cueMain, 2000);
    expect(sentenceSplit).not.toBeNull();
    expect(sentenceSplit?.firstCue).toMatchObject({
      id: "cue_main",
      startMs: 1000,
      endMs: 2000,
      text: "今日は晴れています。",
    });
    expect(sentenceSplit?.secondCue).toMatchObject({
      id: "cue_main_split_2000",
      startMs: 2000,
      endMs: 3000,
      text: "明日は雨の予報です。",
    });
    // スタイルは独立したコピーを保持する
    expect(sentenceSplit?.firstCue.style).toEqual(cueMain.style);
    expect(sentenceSplit?.secondCue.style).toEqual(cueMain.style);
    expect(sentenceSplit?.secondCue.style).not.toBe(sentenceSplit?.firstCue.style);

    // 2. 複数行テロップを分割すると行境界で前後 2 件に分かれる
    const multilineSplit = splitSubtitleCueAtTime(cueNext, 6250);
    expect(multilineSplit).not.toBeNull();
    expect(multilineSplit?.firstCue).toMatchObject({
      startMs: 5000,
      endMs: 6250,
      text: "1行目のテロップ",
    });
    expect(multilineSplit?.secondCue).toMatchObject({
      startMs: 6250,
      endMs: 7500,
      text: "2行目のテロップ",
    });

    // 3. 端から 200ms 未満の分割位置や範囲外は拒否される
    expect(splitSubtitleCueAtTime(cueMain, 1150)).toBeNull();
    expect(splitSubtitleCueAtTime(cueMain, 2850)).toBeNull();
    expect(splitSubtitleCueAtTime(cueMain, 500)).toBeNull();

    // 4. 既存 ID と衝突する候補がある場合は連番サフィックスで一意化する
    const dedupSplit = splitSubtitleCueAtTime(cueMain, 2000, {
      existingCueIds: new Set(["cue_main", "cue_main_split_2000"]),
    });
    expect(dedupSplit?.secondCue.id).toBe("cue_main_split_2000_2");

    // 5. 分割結果 2 件をタイムラインへ永続化すると連続する 2 字幕として並ぶ
    if (!sentenceSplit) throw new Error("Expected sentenceSplit to succeed");
    await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: sentenceSplit.firstCue,
    });
    const afterSplitTimeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: sentenceSplit.secondCue,
    });
    const cues = afterSplitTimeline.tracks.find((t) => t.id === "sub_1")?.subtitleCues ?? [];
    expect(cues).toHaveLength(3);
    expect(cues[0]).toMatchObject({
      id: "cue_main",
      startMs: 1000,
      endMs: 2000,
      text: "今日は晴れています。",
    });
    expect(cues[1]).toMatchObject({
      id: "cue_main_split_2000",
      startMs: 2000,
      endMs: 3000,
      text: "明日は雨の予報です。",
    });
    expect(cues[2]).toMatchObject({ id: "cue_next", startMs: 5000, endMs: 7500 });
  });

  it("シナリオ 4: MultiTrackTimeline が左右トリムハンドル・ドラッグ本体・ブレード分割カーソル付き字幕バーを SSR 描画し、既存クリップ UI も維持する", async () => {
    const { project, timeline, cueMain, cueNext, videoClipId, bgmClipId } =
      await createSubtitleTimelineFixture();

    // 選択ツール (V) 状態での描画
    const selectStudio = buildMockStudio(project, timeline, {
      timelineTool: "select",
      selectedSubtitleCueId: cueMain.id,
    });
    const selectHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: selectStudio }),
    );

    // 字幕バー本体＋左右トリムハンドル＋開始/終了 ms 属性が描画される
    expect(selectHtml).toContain(`data-testid="subtitle-cue-${cueMain.id}"`);
    expect(selectHtml).toContain(`data-subtitle-cue-id="${cueMain.id}"`);
    expect(selectHtml).toContain('data-subtitle-start-ms="1000"');
    expect(selectHtml).toContain('data-subtitle-end-ms="3000"');
    expect(selectHtml).toContain(`data-testid="subtitle-cue-body-${cueMain.id}"`);
    expect(selectHtml).toContain(`data-testid="subtitle-trim-left-${cueMain.id}"`);
    expect(selectHtml).toContain(`data-testid="subtitle-trim-right-${cueMain.id}"`);
    expect(selectHtml).toContain(`aria-label="字幕「${cueMain.text}」の左端をトリム"`);
    expect(selectHtml).toContain(`aria-label="字幕「${cueMain.text}」の右端をトリム"`);
    expect(selectHtml).toContain("左端ドラッグで字幕の開始時刻をトリム");
    expect(selectHtml).toContain("右端ドラッグで字幕の終了時刻をトリム");
    expect(selectHtml).toContain("cursor-ew-resize");
    expect(selectHtml).toContain("cursor-grab");
    expect(selectHtml).toContain(cueMain.text);
    expect(selectHtml).toContain(`data-testid="subtitle-cue-${cueNext.id}"`);

    // 既存の映像クリップ・音声波形・フェードハンドル・リップル削除・I/O レンジ UI を 100% 維持
    expect(selectHtml).toContain(`data-clip-id="${videoClipId}"`);
    expect(selectHtml).toContain(`data-testid="clip-mute-toggle-${videoClipId}"`);
    expect(selectHtml).toContain(`data-testid="audio-waveform-svg-${bgmClipId}"`);
    expect(selectHtml).toContain(`data-testid="clip-fade-in-handle-${bgmClipId}"`);
    expect(selectHtml).toContain(`data-testid="clip-fade-out-handle-${bgmClipId}"`);
    expect(selectHtml).toContain('data-testid="ripple-delete-btn"');
    expect(selectHtml).toContain('data-testid="set-in-point-btn"');

    // ブレードツール (B) 状態では字幕バー本体が分割カーソル＋分割ツールチップへ切り替わる
    const bladeStudio = buildMockStudio(project, timeline, {
      timelineTool: "blade",
      selectedSubtitleCueId: cueMain.id,
    });
    const bladeHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: bladeStudio }),
    );
    expect(bladeHtml).toContain("cursor-crosshair");
    expect(bladeHtml).toContain(`クリック位置で字幕を分割 · ${cueMain.text}`);
  });
});
