import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  createSubtitleTitleTemplatesBridge,
  insertTitleTemplateToTimeline,
  resolveSubtitleCanvasDimensions,
  SubtitleInspectorTab,
} from "../features/timeline/SubtitleInspectorTab";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import {
  BUILTIN_TITLE_TEMPLATES,
  buildTitleInsertionPayload,
  customTitleTemplatesStore,
  TITLE_TEMPLATE_CATEGORIES,
} from "../features/timeline/titleTemplatesEngine";
import type {
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function createInMemoryStorage(initial?: Record<string, string>): Storage {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function buildMockStudio(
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
      version: "0.0.11",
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

async function createLiveSubtitleStudioFixture(initialPlayheadMs = 4500) {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Title_Templates_Wire_Demo",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  let currentTimeline = await client.getTimeline(project.id);
  let selectedSubtitleCueId: string | null = null;
  let currentPlayheadMs = initialPlayheadMs;
  const upsertSpy = vi.fn<(cue: SubtitleCueDto) => Promise<void>>();

  const studio = buildMockStudio(project, currentTimeline, {
    playheadMs: currentPlayheadMs,
    selectedSubtitleCueId,
    setPlayheadMs: (ms: number) => {
      currentPlayheadMs = ms;
      studio.playheadMs = ms;
    },
    setSelectedSubtitleCueId: (id: string | null) => {
      selectedSubtitleCueId = id;
      studio.selectedSubtitleCueId = id;
    },
    upsertSubtitleCue: async (cue: SubtitleCueDto) => {
      await upsertSpy(cue);
      const subtitleTrack = currentTimeline.tracks.find((t) => t.kind === "subtitle");
      if (!subtitleTrack) return;
      currentTimeline = await client.upsertSubtitleCue({
        projectId: project.id,
        trackId: subtitleTrack.id,
        cue,
      });
      studio.timeline = currentTimeline;
      selectedSubtitleCueId = cue.id;
      studio.selectedSubtitleCueId = cue.id;
    },
    exportSubtitlesSrt: async () => {
      const subtitleTrack = currentTimeline.tracks.find((t) => t.kind === "subtitle");
      if (!subtitleTrack) return null;
      return client.exportSubtitlesSrt({
        projectId: project.id,
        trackId: subtitleTrack.id,
      });
    },
  });

  return {
    client,
    project,
    studio,
    upsertSpy,
    getTimeline: () => currentTimeline,
    getSubtitleCues: () =>
      currentTimeline.tracks.find((t) => t.kind === "subtitle")?.subtitleCues ?? [],
  };
}

describe("Issue #187 Part 2: Timeline 字幕・タイトル画面 (SubtitleInspectorTab) への TitleTemplatesPanel ライブ統合シナリオ", () => {
  it("シナリオ 1: TimelineInspector の 6 タブ構成を保ったまま SubtitleInspectorTab で「字幕編集 / タイトルテンプレート」を切り替え、全 5 カテゴリ 10 種のモーションタイトルテンプレートを表示できる", async () => {
    const { studio } = await createLiveSubtitleStudioFixture(6250);

    // 1. TimelineInspector「字幕」タブ経由で「タイトルテンプレート」サブビューを開いても 6 タブヘッダが保たれる
    const templatesInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio,
        initialTab: "subtitle",
        initialSubtitleView: "templates",
      }),
    );

    expect(templatesInspectorHtml).toContain('data-testid="timeline-inspector-tablist"');
    expect(templatesInspectorHtml).toContain('data-testid="inspector-tab-clip"');
    expect(templatesInspectorHtml).toContain('data-testid="inspector-tab-pro"');
    expect(templatesInspectorHtml).toContain('data-testid="inspector-tab-color"');
    expect(templatesInspectorHtml).toContain('data-testid="inspector-tab-subtitle"');
    expect(templatesInspectorHtml).toContain('data-testid="inspector-tab-keyframe"');
    expect(templatesInspectorHtml).toContain('data-testid="inspector-tab-effects"');

    // サブタブ切替（字幕編集 / タイトルテンプレート）が描画され、テンプレート側が選択状態になっていること
    expect(templatesInspectorHtml).toContain('data-testid="subtitle-inspector-subtabs"');
    expect(templatesInspectorHtml).toContain('data-testid="subtitle-subtab-editor"');
    expect(templatesInspectorHtml).toContain('data-testid="subtitle-subtab-templates"');
    expect(templatesInspectorHtml).toMatch(
      /data-testid="subtitle-subtab-templates"[^>]*aria-selected="true"/,
    );
    expect(templatesInspectorHtml).toContain('data-testid="subtitle-templates-view"');
    expect(templatesInspectorHtml).toContain('data-testid="title-templates-panel"');

    // 全 5 カテゴリのタブと 10 種のビルトインテンプレートがギャラリーに描画されていること
    expect(BUILTIN_TITLE_TEMPLATES).toHaveLength(10);
    expect(templatesInspectorHtml).toContain("全 10 件");
    for (const category of TITLE_TEMPLATE_CATEGORIES) {
      expect(templatesInspectorHtml).toContain(`data-category-tab="${category.id}"`);
      expect(templatesInspectorHtml).toContain(category.label);
    }
    for (const template of BUILTIN_TITLE_TEMPLATES) {
      expect(templatesInspectorHtml).toContain(`data-template-id="${template.id}"`);
      expect(templatesInspectorHtml).toContain(template.name);
    }

    // 現在のプレイヘッド時刻 (6250ms = 00:06.25) と挿入ボタンが表示されていること
    expect(templatesInspectorHtml).toContain("TC 00:06.25");
    expect(templatesInspectorHtml).toContain('data-testid="title-insert-button"');
    expect(templatesInspectorHtml).toContain("タイムラインへ挿入");

    // 2. 既定の「字幕編集」サブタブでは従来の字幕編集 UI がそのまま使えること
    const editorViewHtml = renderToStaticMarkup(createElement(SubtitleInspectorTab, { studio }));
    expect(editorViewHtml).toMatch(/data-testid="subtitle-subtab-editor"[^>]*aria-selected="true"/);
    expect(editorViewHtml).toContain("字幕ファイル読込（.srt / .vtt / .ass）");
    expect(editorViewHtml).toContain('aria-label="新規字幕テキスト"');
    expect(editorViewHtml).not.toContain('data-testid="title-templates-panel"');
  });

  it("シナリオ 2: ローワーサードと見出しカードをカスタマイズして「タイムラインへ挿入」を実行すると、正確なプレイヘッド時刻・サニタイズ済み文言・スタイル設定で字幕キューが登録される", async () => {
    const { studio, upsertSpy, getSubtitleCues } = await createLiveSubtitleStudioFixture(12_400);
    const storage = createInMemoryStorage();

    // 1. ローワーサードを選択して主見出し・副見出し・アクセント色・文字サイズ・表示時間・アニメーションをカスタマイズ
    const bridge = createSubtitleTitleTemplatesBridge(studio, { storage });
    const lowerThird = bridge.selectTemplate("builtin_lt_news_broadcast");
    expect(lowerThird?.category).toBe("lower_third");

    bridge.updateOverrides({
      primaryText: "  堀川 慎\u0007  ",
      secondaryText: "設計責任者\t/\nShitateya 開発リード",
      accentColor: "#10B981",
      textColor: "#FFFDF7",
      backgroundColor: "#0F172A",
      backgroundOpacity: 0.85,
      fontFamily: "Noto Serif JP",
      fontSizePx: 46,
      durationMs: 4800,
      animationIn: "slide_up",
      animationOut: "fade_scale",
    });

    const firstResult = await bridge.insertSelectedTitleToTimeline();
    expect(firstResult).not.toBeNull();
    if (!firstResult) return;

    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(firstResult.cue).toMatchObject({
      id: "title_builtin_lt_news_broadcast_12400",
      startMs: 12_400,
      endMs: 17_200,
      text: "堀川 慎\n設計責任者 / Shitateya 開発リード",
      style: {
        fontFamily: "Noto Serif JP",
        fontSize: 46,
        colorHex: "#fffdf7",
        outlineColorHex: "#10b981",
        outlineWidth: 1,
        backgroundHex: "#0f172a",
        backgroundOpacity: 0.85,
        position: "bottom",
        animation: "slide_up",
      },
    });
    expect(firstResult.notice).toContain("堀川 慎");
    expect(firstResult.notice).toContain("4.8秒");
    expect(studio.selectedSubtitleCueId).toBe(firstResult.cue.id);

    // 2. 同じプレイヘッド位置 (12400ms) で見出しカード（空見出しや極端秒数の異常値混入）を挿入しても安全補完・ID 衝突回避される
    const cinemaCard = BUILTIN_TITLE_TEMPLATES.find((t) => t.id === "builtin_tc_cinema_chapter");
    expect(cinemaCard).toBeDefined();
    if (!cinemaCard) return;

    const sameSpotPayload = buildTitleInsertionPayload(
      cinemaCard,
      {
        primaryText: "   ",
        secondaryText: "CHAPTER 02 解説パート",
        accentColor: "#F59E0B",
        durationMs: 90,
        animationIn: "pop_bounce",
      },
      1920,
      1080,
      12_400,
    );
    expect(sameSpotPayload.sanitizedWarnings.length).toBeGreaterThanOrEqual(2);

    const secondResult = await insertTitleTemplateToTimeline(studio, sameSpotPayload);
    expect(secondResult).not.toBeNull();
    if (!secondResult) return;

    expect(secondResult.cue.startMs).toBe(12_400);
    expect(secondResult.cue.endMs).toBe(12_700); // MIN_TITLE_DURATION_MS = 300ms へ安全クランプ
    expect(secondResult.cue.text).toBe(`${cinemaCard.defaults.primaryText}\nCHAPTER 02 解説パート`);
    expect(secondResult.cue.style.position).toBe("center");
    expect(secondResult.cue.style.outlineColorHex).toBe("#f59e0b");
    expect(secondResult.cue.style.animation).toBe("pop");

    // 同じテンプレートを同一時刻に再挿入しても既存キューを上書きせず採番されること
    const duplicateSpotResult = await bridge.insertSelectedTitleToTimeline();
    expect(duplicateSpotResult).not.toBeNull();
    expect(duplicateSpotResult?.cue.id).toBe("title_builtin_lt_news_broadcast_12400_2");

    // 実際のタイムライン字幕トラックへ 3 件すべてが保持されていること
    const cues = getSubtitleCues();
    expect(cues).toHaveLength(3);
    expect(cues.map((c) => c.id)).toEqual([
      "title_builtin_lt_news_broadcast_12400",
      "title_builtin_tc_cinema_chapter_12400",
      "title_builtin_lt_news_broadcast_12400_2",
    ]);

    // 縦型モニタープリセット (9:16) では 1080x1920 キャンバス寸法が自動採用されること
    studio.monitorAspectId = "vertical_9_16";
    expect(resolveSubtitleCanvasDimensions(studio)).toEqual({ width: 1080, height: 1920 });
  });

  it("シナリオ 3: SubtitleInspectorTab 内でカスタムテンプレートを保存・再読込・再利用してタイムラインへ挿入し、字幕編集ビューと SRT 書き出しへ反映できる", async () => {
    const { studio, getSubtitleCues } = await createLiveSubtitleStudioFixture(2500);
    const storage = createInMemoryStorage();

    // 1. コールアウトをベースにカスタマイズしてマイテンプレートとして保存
    const firstBridge = createSubtitleTitleTemplatesBridge(studio, { storage });
    firstBridge.selectTemplate("builtin_co_pointer_box");
    firstBridge.updateOverrides({
      primaryText: "注目ポイント",
      secondaryText: "ワンクリックでスタイルを統一適用",
      accentColor: "#38bdf8",
      fontSizePx: 34,
      durationMs: 3600,
      animationIn: "fade_scale",
    });

    const savedTemplate = firstBridge.saveAsCustomTemplate("解説用ブルー注釈");
    expect(savedTemplate.isCustom).toBe(true);
    expect(savedTemplate.name).toBe("解説用ブルー注釈");
    expect(customTitleTemplatesStore.load(storage)).toHaveLength(1);

    // 2. パネル再描画を想定して SubtitleInspectorTab を「タイトルテンプレート」ビューで開くと、保存済みマイテンプレートが先頭に表示される
    const reloadedTemplatesHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, {
        studio,
        initialView: "templates",
        titleTemplatesStorage: storage,
        initialSelectedTemplateId: savedTemplate.id,
      }),
    );

    expect(reloadedTemplatesHtml).toContain("全 11 件");
    expect(reloadedTemplatesHtml).toContain("マイ 1");
    expect(reloadedTemplatesHtml).toContain("解説用ブルー注釈");
    expect(reloadedTemplatesHtml).toContain("注目ポイント");
    expect(reloadedTemplatesHtml).toContain("ワンクリックでスタイルを統一適用");
    expect(reloadedTemplatesHtml).toContain('data-testid="title-delete-custom-button"');

    // 3. プレイヘッドを 18.5 秒へ移動し、別インスタンスのブリッジでマイテンプレートを再選択してそのままタイムラインへ挿入
    studio.setPlayheadMs(18_500);
    const reloadedBridge = createSubtitleTitleTemplatesBridge(studio, { storage });
    expect(reloadedBridge.getState().customTemplates.map((t) => t.id)).toEqual([savedTemplate.id]);

    reloadedBridge.selectTemplate(savedTemplate.id);
    const inserted = await reloadedBridge.insertSelectedTitleToTimeline();
    expect(inserted).not.toBeNull();
    if (!inserted) return;

    expect(inserted.cue.startMs).toBe(18_500);
    expect(inserted.cue.endMs).toBe(22_100);
    expect(inserted.cue.text).toBe("注目ポイント\nワンクリックでスタイルを統一適用");
    expect(inserted.cue.style.outlineColorHex).toBe("#38bdf8");
    expect(inserted.cue.style.fontSize).toBe(34);
    expect(inserted.cue.style.position).toBe("top");
    expect(inserted.cue.style.animation).toBe("fade");

    // 4. 「字幕編集」サブタブへ戻ると挿入済みタイトルキューが選択状態で表示され、SRT 書き出しにも含まれること
    expect(getSubtitleCues()).toHaveLength(1);
    const editorAfterInsertHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio, initialView: "editor" }),
    );
    expect(editorAfterInsertHtml).toContain("字幕編集 (1)");
    expect(editorAfterInsertHtml).toContain("注目ポイント");
    expect(editorAfterInsertHtml).toContain("ワンクリックでスタイルを統一適用");

    const exportedSrt = await studio.exportSubtitlesSrt();
    expect(exportedSrt).toContain("00:00:18,500 --> 00:00:22,100");
    expect(exportedSrt).toContain("注目ポイント");
  });
});
