import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  buildKaraokeConfigFromPreset,
  DEFAULT_KARAOKE_SUBTITLE_CONFIG,
  evaluateKaraokeCueState,
  formatKaraokeAssDialogue,
  formatKaraokeVttCue,
  isKaraokeSubtitleConfigActive,
  KARAOKE_STYLE_PRESETS,
  presetToSubtitleStylePatch,
  stripKaraokeDelimiters,
  tokenizeSubtitleForKaraoke,
} from "../features/timeline/karaokeSubtitleEngine";
import {
  getKaraokeSubtitleStoreSnapshot,
  KARAOKE_SUBTITLE_STORAGE_KEY,
  karaokeSubtitleActions,
  resolveKaraokeCueConfig,
} from "../features/timeline/karaokeSubtitleStore";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import { SubtitleInspectorTab } from "../features/timeline/SubtitleInspectorTab";
import type {
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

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
      version: "0.0.14",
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

describe("Issue #297: カラオケ語句ハイライト & 放送品質テロップ装飾プリセット 利用者シナリオ", () => {
  beforeEach(() => {
    karaokeSubtitleActions.resetAll({ clearStorage: true });
  });

  afterEach(() => {
    karaokeSubtitleActions.resetAll({ clearStorage: true });
  });

  it("シナリオ 1: 6 種の定番テロップ装飾プリセットを単体適用・全字幕一括適用・永続化復元・標準リセットできる", () => {
    expect(KARAOKE_STYLE_PRESETS.map((preset) => preset.name)).toEqual([
      "シネマ字幕",
      "バラエティ強調",
      "SNSショート縦型",
      "ニュース速報帯",
      "MVカラオケ歌詞",
      "モノクロミニマル",
    ]);

    const storage = createMemoryStorage();
    const projectId = "proj_karaoke_297";

    // 初期状態は参照安定かつ標準字幕（カラオケ無効・プリセットなし）
    const snapA = getKaraokeSubtitleStoreSnapshot();
    const snapB = getKaraokeSubtitleStoreSnapshot();
    expect(snapA).toBe(snapB);
    expect(isKaraokeSubtitleConfigActive(resolveKaraokeCueConfig(snapA, projectId, "cue_1"))).toBe(
      false,
    );

    // 1. 選択中字幕 cue_1 へ「バラエティ強調」を単体適用（cue_2 は標準のまま維持）
    const appliedSingle = karaokeSubtitleActions.applyPresetToCue(
      projectId,
      "cue_1",
      "variety",
      storage,
    );
    expect(appliedSingle.presetId).toBe("variety");
    expect(appliedSingle.karaokeMode).toBe("word");
    expect(presetToSubtitleStylePatch("variety")).toMatchObject({
      fontFamily: "Noto Sans JP",
      fontSize: 54,
    });

    const afterSingle = getKaraokeSubtitleStoreSnapshot();
    expect(resolveKaraokeCueConfig(afterSingle, projectId, "cue_1").presetId).toBe("variety");
    expect(resolveKaraokeCueConfig(afterSingle, projectId, "cue_2")).toEqual(
      DEFAULT_KARAOKE_SUBTITLE_CONFIG,
    );

    // 2. 全字幕一括適用で「SNSショート縦型」を cue_1 / cue_2 / 将来追加の cue_3 へ統一反映
    karaokeSubtitleActions.applyPresetToAllCues(
      projectId,
      ["cue_1", "cue_2"],
      "sns_short",
      storage,
    );
    const afterBatch = getKaraokeSubtitleStoreSnapshot();
    expect(resolveKaraokeCueConfig(afterBatch, projectId, "cue_1").presetId).toBe("sns_short");
    expect(resolveKaraokeCueConfig(afterBatch, projectId, "cue_2").presetId).toBe("sns_short");
    expect(resolveKaraokeCueConfig(afterBatch, projectId, "cue_3").presetId).toBe("sns_short");
    expect(storage.getItem(KARAOKE_SUBTITLE_STORAGE_KEY)).toContain("sns_short");

    // 3. ストレージ再読込で状態が復元される
    karaokeSubtitleActions.resetAll();
    expect(
      resolveKaraokeCueConfig(getKaraokeSubtitleStoreSnapshot(), projectId, "cue_1").presetId,
    ).toBeNull();

    const hydrated = karaokeSubtitleActions.hydrateFromStorage(storage);
    expect(resolveKaraokeCueConfig(hydrated, projectId, "cue_1").presetId).toBe("sns_short");
    expect(resolveKaraokeCueConfig(hydrated, projectId, "cue_2").karaokeMode).toBe("word");

    // 4. 個別リセットで cue_1 を標準字幕へ戻せる
    karaokeSubtitleActions.resetCueConfig(projectId, "cue_1", storage);
    expect(
      isKaraokeSubtitleConfigActive(
        resolveKaraokeCueConfig(getKaraokeSubtitleStoreSnapshot(), projectId, "cue_1"),
      ),
    ).toBe(false);
    expect(
      resolveKaraokeCueConfig(getKaraokeSubtitleStoreSnapshot(), projectId, "cue_2").presetId,
    ).toBe("sns_short");
  });

  it("シナリオ 2: 日本語・英語・カスタム `|` 区切りを語句／文字／塗りつぶし方式で分割し、再生時刻連動と VTT/ASS カラオケ整形が正確に進む", () => {
    // 1. 日本語＋英語混在テキストの自動語句分割
    const mixedTokens = tokenizeSubtitleForKaraoke("DaVinci Resolveで字幕を作る！", "word", {
      startMs: 1000,
      endMs: 5000,
    });
    expect(mixedTokens.map((t) => t.text)).toEqual([
      "DaVinci",
      "Resolve",
      "で",
      "字幕を",
      "作る！",
    ]);
    expect(mixedTokens[1].leadingSpace).toBe(true);
    expect(mixedTokens[0].startMs).toBe(1000);
    expect(mixedTokens[mixedTokens.length - 1].endMs).toBe(5000);

    // 2. カスタム `|` 区切りによる明示的な文節分割（表示テキストからは `|` を除去）
    const customCue: SubtitleCueDto = {
      id: "cue_mv_1",
      startMs: 1000,
      endMs: 4000,
      text: "今夜|この街で|歌おう",
      style: { ...DEFAULT_SUBTITLE_STYLE },
    };
    const wordConfig = buildKaraokeConfigFromPreset("variety");
    expect(stripKaraokeDelimiters(customCue.text)).toBe("今夜この街で歌おう");

    const startEval = evaluateKaraokeCueState(customCue, 1100, wordConfig);
    expect(startEval.tokens.map((item) => item.token.text)).toEqual(["今夜", "この街で", "歌おう"]);
    expect(startEval.activeTokenIndex).toBe(0);
    expect(startEval.tokens.map((item) => item.phase)).toEqual(["active", "upcoming", "upcoming"]);

    const midEval = evaluateKaraokeCueState(customCue, 2200, wordConfig);
    expect(midEval.activeTokenIndex).toBe(1);
    expect(midEval.tokens.map((item) => item.phase)).toEqual(["passed", "active", "upcoming"]);

    const endEval = evaluateKaraokeCueState(customCue, 3600, wordConfig);
    expect(endEval.activeTokenIndex).toBe(2);
    expect(endEval.tokens.map((item) => item.phase)).toEqual(["passed", "passed", "active"]);

    // 3. 文字ごと進行（char モード）では 1 文字ずつステップする
    const charConfig = buildKaraokeConfigFromPreset("minimal_mono");
    const charEval = evaluateKaraokeCueState(customCue, 2500, charConfig);
    expect(charEval.tokens).toHaveLength(9);
    expect(charEval.tokens.some((item) => item.phase === "passed")).toBe(true);
    expect(charEval.tokens.filter((item) => item.phase === "active")).toHaveLength(1);
    expect(charEval.tokens.some((item) => item.phase === "upcoming")).toBe(true);

    // 4. 左から塗りつぶし（sweep モード）は 0..1 で連続進行する
    const sweepConfig = buildKaraokeConfigFromPreset("mv_karaoke");
    const sweepStart = evaluateKaraokeCueState(customCue, 1000, sweepConfig);
    const sweepMid = evaluateKaraokeCueState(customCue, 2500, sweepConfig);
    const sweepEnd = evaluateKaraokeCueState(customCue, 3999, sweepConfig);
    expect(sweepStart.cueProgress).toBe(0);
    expect(sweepMid.cueProgress).toBeCloseTo(0.5, 2);
    expect(sweepEnd.cueProgress).toBeGreaterThan(0.99);

    // 5. WebVTT カラオケタグ (<HH:MM:SS.mmm>) & ASS カラオケタグ ({\kf}) 生成
    const vttCue = formatKaraokeVttCue(customCue, wordConfig);
    expect(vttCue).toContain("00:00:01.000 --> 00:00:04.000");
    expect(vttCue).toMatch(
      /今夜<\d{2}:\d{2}:\d{2}\.\d{3}>この街で<\d{2}:\d{2}:\d{2}\.\d{3}>歌おう/,
    );

    const assLine = formatKaraokeAssDialogue(customCue, sweepConfig);
    expect(assLine).toContain("Dialogue: 0,0:00:01.00,0:00:04.00");
    expect(assLine).toContain("{\\kf");
  });

  it("シナリオ 3: ProgramMonitor が開始・中盤・終盤でカラオケ強調と塗りつぶしを描画し、標準字幕モードは既存描画を崩さない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Karaoke Monitor Live Preview",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    const timeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "cue_live",
        startMs: 1000,
        endMs: 4000,
        text: "今夜|この街で|歌おう",
        style: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Noto Sans JP", fontSize: 48 },
      },
    });

    // 1. カラオケ無効＆プリセット未設定時は従来の通常字幕描画をそのまま維持する
    const defaultStudio = buildMockStudio(project, timeline, { playheadMs: 2200 });
    const defaultHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: defaultStudio }),
    );
    expect(defaultHtml).toContain('data-testid="monitor-subtitle-cue"');
    expect(defaultHtml).not.toContain('data-testid="monitor-karaoke-subtitle"');
    expect(defaultHtml).toContain("今夜|この街で|歌おう");

    // 2. 「バラエティ強調（語句ハイライト）」適用時は再生ヘッド位置に応じて passed / active / upcoming が切り替わる
    karaokeSubtitleActions.applyPresetToCue(project.id, "cue_live", "variety");

    const startHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMockStudio(project, timeline, { playheadMs: 1150 }),
      }),
    );
    expect(startHtml).toContain('data-testid="monitor-karaoke-subtitle"');
    expect(startHtml).toContain('data-karaoke-mode="word"');
    expect(startHtml).toContain('data-karaoke-preset="variety"');
    expect(startHtml).toContain('data-karaoke-active-index="0"');
    expect(startHtml).not.toContain("|");

    const midHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMockStudio(project, timeline, { playheadMs: 2250 }),
      }),
    );
    expect(midHtml).toContain('data-karaoke-active-index="1"');
    expect(midHtml).toContain('data-karaoke-phase="passed"');
    expect(midHtml).toContain('data-karaoke-phase="active"');
    expect(midHtml).toContain('data-karaoke-phase="upcoming"');

    const endHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMockStudio(project, timeline, { playheadMs: 3700 }),
      }),
    );
    expect(endHtml).toContain('data-karaoke-active-index="2"');

    // 3. 「MVカラオケ歌詞（左から塗りつぶし）」では clip-path による連続塗りつぶしを描画する
    karaokeSubtitleActions.applyPresetToCue(project.id, "cue_live", "mv_karaoke");
    const sweepMidHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, {
        studio: buildMockStudio(project, timeline, { playheadMs: 2500 }),
      }),
    );
    expect(sweepMidHtml).toContain('data-karaoke-mode="sweep"');
    expect(sweepMidHtml).toContain('data-testid="monitor-karaoke-sweep-fill"');
    expect(sweepMidHtml).toContain("clip-path:inset(0 50.00% 0 0)");
  });

  it("シナリオ 4: SubtitleInspectorTab は初期折りたたみ状態で既存字幕機能を維持しつつ、展開時に全 6 プリセットとカラオケ設定を提供する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Subtitle Inspector Karaoke Studio",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    const timeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "cue_1",
        startMs: 500,
        endMs: 3500,
        text: "今夜|この街で|歌おう",
        style: { ...DEFAULT_SUBTITLE_STYLE, fontFamily: "Noto Sans JP", fontSize: 44 },
      },
    });

    const studio = buildMockStudio(project, timeline, {
      selectedSubtitleCueId: "cue_1",
      playheadMs: 1900,
    });

    // 1. 初期状態は <details> が折りたたまれ、既存 UI（SRT/VTT・音声同期・選択字幕編集）を押し下げない
    const collapsedHtml = renderToStaticMarkup(createElement(SubtitleInspectorTab, { studio }));
    expect(collapsedHtml).toContain('data-testid="karaoke-subtitle-section"');
    expect(collapsedHtml).not.toContain('data-testid="karaoke-subtitle-section" open=""');
    expect(collapsedHtml).toContain("カラオケ強調・テロップ装飾");
    expect(collapsedHtml).toContain("SRT 書き出し");
    expect(collapsedHtml).toContain("VTT 書き出し");
    expect(collapsedHtml).toContain('aria-label="選択字幕テキスト"');

    // 2. 展開時は 6 種の日本語プリセット・4 種の進行方式・区切りヒント・単体／一括適用ボタンが揃う
    karaokeSubtitleActions.applyPresetToCue(project.id, "cue_1", "mv_karaoke");
    const expandedHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio, initialKaraokeOpen: true }),
    );
    expect(expandedHtml).toContain('data-testid="karaoke-subtitle-panel"');
    for (const preset of KARAOKE_STYLE_PRESETS) {
      expect(expandedHtml).toContain(preset.name);
      expect(expandedHtml).toContain(`data-testid="karaoke-preset-${preset.id}"`);
    }
    expect(expandedHtml).toContain("オフ");
    expect(expandedHtml).toContain("語句ハイライト");
    expect(expandedHtml).toContain("文字ごと進行");
    expect(expandedHtml).toContain("左から塗りつぶし");
    expect(expandedHtml).toContain('data-testid="karaoke-inline-preview"');
    expect(expandedHtml).toContain('data-testid="karaoke-split-hint"');
    expect(expandedHtml).toContain("選択中の字幕へ適用");
    expect(expandedHtml).toContain("全字幕へ一括適用");
    expect(expandedHtml).toContain("標準字幕へ戻す");
  });
});
