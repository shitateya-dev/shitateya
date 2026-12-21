import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_SUBTITLE_STYLE, type LayoutDensity } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  compoundSequenceStoreActions,
  getActiveEditableContext,
  getActiveSequence,
  getCompoundSequenceState,
  resetCompoundSequenceState,
} from "../features/timeline/compoundSequenceStore";
import {
  MultiTrackTimeline,
  mapSequencePresetToMonitorAspect,
} from "../features/timeline/MultiTrackTimeline";
import { resetAudioMixerState } from "../features/timeline/playbackEngine";
import { resetProEditsState } from "../features/timeline/proEditsStore";
import { timelineEditingStoreActions } from "../features/timeline/timelineEditingMath";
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
      version: "0.0.9",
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

async function createMultiTrackFixture() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Compound_Bar_Wiring_Scenario",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });

  const added = await client.addMediaAssets({
    projectId: project.id,
    paths: [
      "/media/op_bg.mp4",
      "/media/main_talk.mp4",
      "/media/op_logo.png",
      "/media/bgm_loop.wav",
      "/media/op_jingle.wav",
    ],
  });
  const [opBgAsset, talkAsset, opLogoAsset, bgmAsset, jingleAsset] = added.addedAssets;

  let timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v1",
    items: [
      { assetId: opBgAsset.id, durationMs: 3000 },
      { assetId: talkAsset.id, durationMs: 6000 },
    ],
    placementMode: "append",
  });
  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v2",
    items: [{ assetId: opLogoAsset.id, durationMs: 2500 }],
    placementMode: "append",
  });
  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_bgm",
    items: [{ assetId: bgmAsset.id, durationMs: 9000 }],
    placementMode: "append",
  });
  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_sfx",
    items: [{ assetId: jingleAsset.id, durationMs: 2500 }],
    placementMode: "append",
  });

  const subtitleCue: SubtitleCueDto = {
    id: "cue_intro",
    startMs: 1000,
    endMs: 3200,
    text: "マルチシーケンス＆複合クリップ編集",
    style: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Noto Sans JP", fontSize: 48 },
  };
  timeline = await client.upsertSubtitleCue({
    projectId: project.id,
    trackId: "sub_1",
    cue: subtitleCue,
  });

  const v1Clips = timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
  const v2Clips = timeline.tracks.find((t) => t.id === "v2")?.clips ?? [];
  const bgmClips = timeline.tracks.find((t) => t.id === "a_bgm")?.clips ?? [];
  const sfxClips = timeline.tracks.find((t) => t.id === "a_sfx")?.clips ?? [];

  return {
    project: added.project,
    timeline,
    opBgClipId: v1Clips[0]?.id ?? "",
    talkClipId: v1Clips[1]?.id ?? "",
    opLogoClipId: v2Clips[0]?.id ?? "",
    bgmClipId: bgmClips[0]?.id ?? "",
    jingleClipId: sfxClips[0]?.id ?? "",
    subtitleCue,
  };
}

describe("Issue #128 第2弾: MultiTrackTimeline への CompoundSequenceBar 統合シナリオ", () => {
  afterEach(() => {
    resetCompoundSequenceState();
    timelineEditingStoreActions.resetTimelineEditingSession();
    resetAudioMixerState();
    resetProEditsState();
  });

  it("シナリオ 1: MultiTrackTimeline ツールバー直上に CompoundSequenceBar が描画され、既存のクリップ・字幕・波形・フェード・I/O・リップル削除 UI を全画面密度で 100% 維持する", async () => {
    const { project, timeline, opBgClipId, bgmClipId, subtitleCue } =
      await createMultiTrackFixture();

    const densities: readonly LayoutDensity[] = ["desktop", "laptop", "compact"];
    for (const density of densities) {
      const studio = buildMockStudio(project, timeline, {
        density,
        viewportWidth: density === "desktop" ? 1920 : density === "laptop" ? 1366 : 960,
      });

      const html = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));

      // CompoundSequenceBar がタイムラインツールバーより前（直上）に描画される
      const barIdx = html.indexOf('data-testid="compound-sequence-bar"');
      const toolbarIdx = html.indexOf('data-testid="ripple-delete-btn"');
      expect(barIdx).toBeGreaterThan(-1);
      expect(toolbarIdx).toBeGreaterThan(barIdx);

      // シーケンスタブ・プリセット追加・9:16 自動リフレーム・複合クリップ導線が揃っている
      expect(html).toContain('data-testid="sequence-tab-seq_main"');
      expect(html).toContain("メイン本編");
      expect(html).toContain("16:9");
      expect(html).toContain("1920×1080");
      expect(html).toContain('data-testid="add-sequence-preset-btn"');
      expect(html).toContain("＋シーケンス追加");
      expect(html).toContain('data-testid="reframe-vertical-short-btn"');
      expect(html).toContain("9:16 ショート複製");
      expect(html).toContain('data-testid="nest-compound-clip-btn"');
      expect(html).toContain('data-testid="decompose-compound-clip-btn"');

      // 既存の全タイムライン UI が一切損なわれていない
      expect(html).toContain(`data-clip-id="${opBgClipId}"`);
      expect(html).toContain(`data-testid="clip-mute-toggle-${opBgClipId}"`);
      expect(html).toContain(`data-testid="audio-waveform-svg-${bgmClipId}"`);
      expect(html).toContain(`data-testid="clip-fade-in-handle-${bgmClipId}"`);
      expect(html).toContain(`data-testid="clip-fade-out-handle-${bgmClipId}"`);
      expect(html).toContain(`data-testid="subtitle-cue-${subtitleCue.id}"`);
      expect(html).toContain(`data-testid="subtitle-trim-left-${subtitleCue.id}"`);
      expect(html).toContain(`data-testid="subtitle-trim-right-${subtitleCue.id}"`);
      expect(html).toContain('data-testid="set-in-point-btn"');
      expect(html).toContain('data-testid="set-out-point-btn"');
    }
  });

  it("シナリオ 2: 同一プロジェクト内で 9:16 縦型ショートを自動リフレーム複製・新規シーケンス追加し、タブ切替で MultiTrackTimeline 表示とモニター比率マッピングが連動する", async () => {
    const { project, timeline, opBgClipId, talkClipId, subtitleCue } =
      await createMultiTrackFixture();

    compoundSequenceStoreActions.initFromTimeline(timeline, {
      initialSequenceName: "メイン本編",
    });

    // 1. 16:9 本編から 9:16 縦型ショートを自動リフレーム複製してアクティブ化
    const shortSeq = compoundSequenceStoreActions.reframeSequenceToVerticalShort("seq_main", {
      name: "ショート切り抜き",
    });
    expect(shortSeq).not.toBeNull();
    if (!shortSeq) throw new Error("Expected 9:16 reframed short sequence");

    expect(mapSequencePresetToMonitorAspect(shortSeq.presetId)).toBe("vertical_9_16");
    expect(mapSequencePresetToMonitorAspect("landscape_16_9")).toBe("landscape_16_9");
    expect(mapSequencePresetToMonitorAspect("square_1_1")).toBe("square_1_1");
    expect(mapSequencePresetToMonitorAspect("uhd_4k_16_9")).toBe("landscape_16_9");

    // 2. さらに 1:1 正方形シーケンスも追加（非アクティブのまま）
    const squareSeq = compoundSequenceStoreActions.createSequence({
      presetId: "square_1_1",
      name: "SNS正方形告知",
      activate: false,
    });

    const studio = buildMockStudio(project, timeline);
    const shortActiveHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));

    // 3 シーケンスすべてのタブと解像度バッジが描画され、9:16 ショート側がアクティブ
    expect(shortActiveHtml).toContain('data-testid="sequence-tab-seq_main" data-active="false"');
    expect(shortActiveHtml).toContain(
      `data-testid="sequence-tab-${shortSeq.id}" data-active="true"`,
    );
    expect(shortActiveHtml).toContain(
      `data-testid="sequence-tab-${squareSeq.id}" data-active="false"`,
    );
    expect(shortActiveHtml).toContain("ショート切り抜き");
    expect(shortActiveHtml).toContain("1080×1920");
    expect(shortActiveHtml).toContain("SNS正方形告知");
    expect(shortActiveHtml).toContain("1080×1080");

    // 9:16 ショート側でも複製されたクリップ＆字幕がエラーなく描画される
    expect(shortActiveHtml).toContain(`data-clip-id="${opBgClipId}"`);
    expect(shortActiveHtml).toContain(`data-clip-id="${talkClipId}"`);
    expect(shortActiveHtml).toContain(`data-testid="subtitle-cue-${subtitleCue.id}"`);

    // 3. 1:1 正方形（空シーケンス）へ切り替えると本編クリップは混入せず空ガイダンスが表示される
    compoundSequenceStoreActions.switchActiveSequence(squareSeq.id);
    const squareActiveHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(squareActiveHtml).toContain(
      `data-testid="sequence-tab-${squareSeq.id}" data-active="true"`,
    );
    expect(squareActiveHtml).not.toContain(`data-clip-id="${opBgClipId}"`);
    expect(squareActiveHtml).toContain(
      "メディアプールから写真・動画・音声を追加するとここへ順番に並びます",
    );

    // 4. 16:9 本編へ戻すと元の 16:9 クリップ構成がそのまま復元される
    compoundSequenceStoreActions.switchActiveSequence("seq_main");
    const mainRestoredHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(mainRestoredHtml).toContain('data-testid="sequence-tab-seq_main" data-active="true"');
    expect(mainRestoredHtml).toContain(`data-clip-id="${opBgClipId}"`);
    expect(mainRestoredHtml).toContain(`data-clip-id="${talkClipId}"`);
  });

  it("シナリオ 3: 複数選択クリップから複合クリップ作成 → タイムライン上の複合ブロック描画 → パンくずによる内部編集と親復帰 → 展開（分解）まで一貫連動する", async () => {
    const { project, timeline, opBgClipId, talkClipId, opLogoClipId, jingleClipId } =
      await createMultiTrackFixture();

    compoundSequenceStoreActions.initFromTimeline(timeline, {
      initialSequenceName: "メイン本編",
    });

    // 1. V1 + V2 + A3 の 3 クリップを複数選択すると、複合クリップ化ボタン (3) が有効化される
    const multiSelection = [
      { trackId: "v1", clipId: opBgClipId },
      { trackId: "v2", clipId: opLogoClipId },
      { trackId: "a_sfx", clipId: jingleClipId },
    ];
    timelineEditingStoreActions.setSelectedClips(multiSelection);

    const studio = buildMockStudio(project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: opBgClipId,
    });
    const preNestHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(preNestHtml).toContain("複合クリップ化 (3)");
    expect(preNestHtml).toContain('data-testid="multi-selection-badge"');
    expect(preNestHtml).toContain("3 件選択中");

    // 2. 選択中の 3 クリップを複合クリップ「OP演出」へネスト化
    const createdCompound = compoundSequenceStoreActions.nestClipsIntoCompound(multiSelection, {
      name: "OP演出",
    });
    expect(createdCompound).not.toBeNull();
    if (!createdCompound) throw new Error("Expected created compound clip");

    // 作成した複合クリップを選択状態にすると、親タイムラインに複合ブロック＋バッジが表示され「中身を開く」「展開（分解）」が使える
    timelineEditingStoreActions.setSelectedClips([
      { trackId: createdCompound.hostTrackId, clipId: createdCompound.id },
    ]);
    const postNestStudio = buildMockStudio(project, timeline, {
      selectedTrackId: createdCompound.hostTrackId,
      selectedClipId: createdCompound.id,
    });
    const postNestHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: postNestStudio }),
    );

    expect(postNestHtml).toContain(`data-compound-clip-id="${createdCompound.id}"`);
    expect(postNestHtml).toContain(`data-testid="compound-clip-badge-${createdCompound.id}"`);
    expect(postNestHtml).toContain("複合·3");
    expect(postNestHtml).toContain("OP演出");
    expect(postNestHtml).toContain('data-testid="open-compound-clip-btn"');
    expect(postNestHtml).toContain("中身を開く");
    expect(postNestHtml).toContain('data-testid="decompose-compound-clip-btn"');
    // 元の 3 クリップは親タイムラインから複合クリップ内へ集約され、本編トークはそのまま残る
    expect(postNestHtml).not.toContain(`data-clip-id="${opBgClipId}"`);
    expect(postNestHtml).not.toContain(`data-clip-id="${opLogoClipId}"`);
    expect(postNestHtml).not.toContain(`data-clip-id="${jingleClipId}"`);
    expect(postNestHtml).toContain(`data-clip-id="${talkClipId}"`);

    // 3. 複合クリップの中へ潜ると、パンくずナビと内部クリップ群が MultiTrackTimeline へライブ描画される
    compoundSequenceStoreActions.openCompoundClip(createdCompound.id);
    timelineEditingStoreActions.clearClipSelection();
    const nestedStudio = buildMockStudio(project, timeline);
    const insideNestedHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: nestedStudio }),
    );

    expect(insideNestedHtml).toContain('data-testid="compound-breadcrumb-nav"');
    expect(insideNestedHtml).toContain("ネスト編集中");
    expect(insideNestedHtml).toContain("メイン本編 16:9");
    expect(insideNestedHtml).toContain("複合クリップ: OP演出");
    expect(insideNestedHtml).toContain('data-testid="exit-compound-clip-btn"');
    expect(insideNestedHtml).toContain("親タイムラインへ戻る");
    // 内部タイムラインに内包 3 クリップが現れ、外側の本編トークは見えない
    expect(insideNestedHtml).toContain(`data-clip-id="${opBgClipId}"`);
    expect(insideNestedHtml).toContain(`data-clip-id="${opLogoClipId}"`);
    expect(insideNestedHtml).toContain(`data-clip-id="${jingleClipId}"`);
    expect(insideNestedHtml).not.toContain(`data-clip-id="${talkClipId}"`);

    // 4. 内部クリップを編集（尺を 4800ms へ延長）して親タイムラインへ戻ると、親側の複合クリップ尺へ即時同期される
    compoundSequenceStoreActions.updateNestedClipInCompound(
      createdCompound.id,
      "v1",
      opBgClipId,
      (clip) => ({
        ...clip,
        name: "OP背景_改訂版",
        durationMs: 4800,
      }),
    );
    compoundSequenceStoreActions.exitCompoundClip();

    const afterExitState = getCompoundSequenceState();
    expect(getActiveEditableContext(afterExitState).depth).toBe(0);
    expect(getActiveSequence(afterExitState).compoundClips[createdCompound.id]?.durationMs).toBe(
      4800,
    );

    const backOnParentHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: postNestStudio }),
    );
    expect(backOnParentHtml).not.toContain('data-testid="compound-breadcrumb-nav"');
    expect(backOnParentHtml).toContain(`data-compound-clip-id="${createdCompound.id}"`);

    // 5. 複合クリップを展開（分解）すると、元の 3 クリップが編集後の内容のまま個別トラックへ戻る
    const restoredRefs = compoundSequenceStoreActions.decomposeCompoundClip(createdCompound.id);
    expect(restoredRefs).toHaveLength(3);
    timelineEditingStoreActions.setSelectedClips(restoredRefs);

    const afterDecomposeHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: nestedStudio }),
    );
    expect(afterDecomposeHtml).not.toContain(`data-compound-clip-id="${createdCompound.id}"`);
    expect(afterDecomposeHtml).toContain(`data-clip-id="${opBgClipId}"`);
    expect(afterDecomposeHtml).toContain("OP背景_改訂版");
    expect(afterDecomposeHtml).toContain(`data-clip-id="${opLogoClipId}"`);
    expect(afterDecomposeHtml).toContain(`data-clip-id="${jingleClipId}"`);
    expect(afterDecomposeHtml).toContain(`data-clip-id="${talkClipId}"`);
  });
});
