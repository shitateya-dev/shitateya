import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import { MulticamSwitcherPanel } from "../features/timeline/MulticamSwitcherPanel";
import {
  collectMulticamSourceAssets,
  multicamStoreActions,
  reconcileMulticamGroupWithAssets,
  resolveMulticamProjectState,
} from "../features/timeline/multicamStore";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import {
  BUILTIN_POWER_GRADES,
  powerGradesStoreActions,
} from "../features/timeline/powerGradesEngine";
import { SubtitleInspectorTab } from "../features/timeline/SubtitleInspectorTab";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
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
      version: "0.0.13",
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
    playheadMs: 1250,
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
    selectedTrackId: firstVideoTrack?.id ?? "v1",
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

function extractTagByTestId(html: string, testId: string): string {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return html.match(new RegExp(`<[^>]*data-testid="${escaped}"[^>]*>`))?.[0] ?? "";
}

describe("Issue #234: タイムライン UX 仕上げ（マルチカム 2×2 収まり・色調タブ一本化・字幕固定切替バー）利用者シナリオ", () => {
  beforeEach(() => {
    multicamStoreActions.reset({ clearStorage: true });
    powerGradesStoreActions.resetPowerGradesState({ clearStorage: true });
  });

  afterEach(() => {
    multicamStoreActions.reset({ clearStorage: true });
    powerGradesStoreActions.resetPowerGradesState({ clearStorage: true });
  });

  it("シナリオ 1: 素材を後から複数追加してもカメラ1〜4へ自動割当され、日本語表記と下部固定フッターで1280×720でも全4カメラと確定配置ボタンへ到達できる", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "対談収録ノートPC検証",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    // 1. 最初は1本だけの状態でマルチカムを開く -> カメラ1のみ割当
    const firstAdd = await client.addMediaAssets({
      projectId: created.id,
      paths: ["/studio/cam1_main.mp4"],
    });
    multicamStoreActions.setViewMode(
      "multicam",
      created.id,
      firstAdd.project.mediaPool,
      created.name,
    );
    const afterFirstState = resolveMulticamProjectState(
      multicamStoreActions.setActiveProject(created.id, firstAdd.project.mediaPool, created.name),
      created.id,
      firstAdd.project.mediaPool,
      created.name,
    );
    expect(afterFirstState.group.angles).toHaveLength(1);
    expect(afterFirstState.group.angles[0].index).toBe(1);

    // 2. 後からカメラ2〜4用の素材（動画・画像混在＋BGM）を追加 -> 空きカメラ2〜4へ自動で割り当てられる
    const secondAdd = await client.addMediaAssets({
      projectId: created.id,
      paths: [
        "/studio/cam2_guest.mp4",
        "/studio/cam3_hand.mp4",
        "/studio/cam4_slide.png",
        "/studio/bgm_loop.mp3",
      ],
    });
    const timeline = await client.getTimeline(created.id);
    const syncedState = resolveMulticamProjectState(
      multicamStoreActions.setActiveProject(created.id, secondAdd.project.mediaPool, created.name),
      created.id,
      secondAdd.project.mediaPool,
      created.name,
    );

    expect(syncedState.group.angles).toHaveLength(4);
    expect(syncedState.group.angles.map((a) => a.index)).toEqual([1, 2, 3, 4]);
    expect(syncedState.group.angles.map((a) => a.assetName)).toEqual([
      "cam1_main.mp4",
      "cam2_guest.mp4",
      "cam3_hand.mp4",
      "cam4_slide.png",
    ]);

    // タイムラインクリップ由来の素材も補完候補に含まれること
    const timelineWithClip = await client.appendMediaClips({
      projectId: created.id,
      trackId: "v1",
      items: [{ assetId: firstAdd.addedAssets[0].id, name: "cam1_main.mp4", durationMs: 4000 }],
    });
    const collected = collectMulticamSourceAssets([], timelineWithClip);
    expect(collected).toHaveLength(1);
    expect(collected[0].kind).toBe("video");

    // 3. 1280×720 (laptop) の ProgramMonitor マルチカム表示で全4カメラ・日本語表記・固定フッター (shrink-0) を検証
    const studio = buildMockStudio(secondAdd.project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
      playheadMs: 1500,
    });
    const monitorHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));

    // 4カメラすべてが割り当てられて描画される
    expect(monitorHtml).toContain('data-testid="multicam-angle-card-1"');
    expect(monitorHtml).toContain('data-testid="multicam-angle-card-2"');
    expect(monitorHtml).toContain('data-testid="multicam-angle-card-3"');
    expect(monitorHtml).toContain('data-testid="multicam-angle-card-4"');

    // レスポンシブ 2×2 グリッド（flex-1 min-h-0）と下部固定フッター（shrink-0）で切替ストリップ・確定配置が隠れない
    const viewportTag = extractTagByTestId(monitorHtml, "monitor-multicam-viewport");
    expect(viewportTag).toContain("overflow-hidden");
    const gridTag = extractTagByTestId(monitorHtml, "multicam-angle-grid");
    expect(gridTag).toContain("flex-1");
    expect(gridTag).toContain("min-h-0");
    expect(gridTag).toContain("grid-cols-2");
    expect(gridTag).toContain("grid-rows-2");

    const stickyFooterTag = extractTagByTestId(monitorHtml, "multicam-sticky-footer");
    expect(stickyFooterTag).toContain("shrink-0");
    expect(monitorHtml).toContain('data-testid="multicam-cut-strip"');
    expect(monitorHtml).toContain('data-testid="multicam-commit-clips-btn"');
    expect(monitorHtml).toContain("タイムラインへ確定配置");

    // 自然な日本語表記で統一され、英語スタジオタグ (LIVE CAM / ON AIR / KEY / SRC / CAM) が残らない
    expect(monitorHtml).toContain("放送中 カメラ1");
    expect(monitorHtml).toContain("放送中");
    expect(monitorHtml).toContain("キー2");
    expect(monitorHtml).toContain("キー3");
    expect(monitorHtml).toContain("キー4");
    expect(monitorHtml).toContain("素材 00:01.500");
    expect(monitorHtml).not.toContain("LIVE CAM");
    expect(monitorHtml).not.toContain("ON AIR");
    expect(monitorHtml).not.toContain("KEY 2");
    expect(monitorHtml).not.toContain("SRC 00:");
    expect(monitorHtml).not.toContain("CAM 1");
    expect(monitorHtml).not.toContain("CAM 2");

    // 4. 手動でカメラ4を未割当にした場合は自動補完で勝手に上書きされず「カメラ4 未割当」を日本語表示する
    multicamStoreActions.assignAngleAsset(
      4,
      null,
      secondAdd.project.mediaPool,
      created.id,
      created.name,
    );
    const afterManualClear = reconcileMulticamGroupWithAssets(
      multicamStoreActions.setActiveProject(created.id, secondAdd.project.mediaPool, created.name)
        .group,
      secondAdd.project.mediaPool,
      created.name,
    );
    expect(afterManualClear.angles.map((a) => a.index)).toEqual([1, 2, 3]);

    const clearedHtml = renderToStaticMarkup(
      createElement(MulticamSwitcherPanel, {
        group: afterManualClear,
        playheadMs: 0,
        totalDurationMs: 6000,
        onChangeGroup: () => {},
      }),
    );
    expect(clearedHtml).toContain("カメラ4 未割当");
    expect(clearedHtml).not.toContain("CAM 4");
  });

  it("シナリオ 2: ノートPC画面の色調タブでコピー＆貼り付けが1系統に統一され、PowerGrades カードのボタン・見出しが見切れず既定折りたたみで迷わず操作できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "色調タブUX検証",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/scene_a.mp4", "/media/scene_b.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: added.addedAssets.map((asset, idx) => ({
        assetId: asset.id,
        name: `カット${idx + 1}`,
        durationMs: 4000,
      })),
    });
    const selectedClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0] ?? null;
    expect(selectedClip).not.toBeNull();

    const laptopStudio = buildMockStudio(added.project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
      selectedTrackId: "v1",
      selectedClipId: selectedClip?.id ?? null,
    });

    // 1. 1280×720 (laptop) の既定状態では重い補助セクションが折りたたまれ、すぐ全体を見渡せる
    const compactColorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: laptopStudio, initialTab: "color" }),
    );
    for (const toggleId of [
      "timeline-lut-toggle",
      "timeline-color-match-toggle",
      "timeline-powergrades-toggle",
      "timeline-scopes-toggle",
    ]) {
      const toggleTag = extractTagByTestId(compactColorHtml, toggleId);
      expect(toggleTag).toContain('aria-expanded="false"');
    }

    // 2. 全セクション展開時でもコピー＆貼り付けは上部1系統のみ（PowerGrades 内の重複ボタン対は廃止）
    const expandedColorHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, {
        studio: laptopStudio,
        selectedClip,
        initialLutOpen: true,
        initialColorMatchOpen: true,
        initialPowerGradesOpen: true,
        initialScopesOpen: true,
      }),
    );

    expect(expandedColorHtml.match(/data-testid="color-grade-copy-btn"/g)).toHaveLength(1);
    expect(expandedColorHtml.match(/data-testid="color-grade-paste-btn"/g)).toHaveLength(1);
    expect(expandedColorHtml).not.toContain('data-testid="powergrades-copy-grade-btn"');
    expect(expandedColorHtml).not.toContain('data-testid="powergrades-paste-grade-btn"');
    expect(expandedColorHtml).not.toContain("選択クリップへペースト");

    // 上部コピー・貼り付けボタンと属性選択ピルが非折り返しで見切れずに収まる
    const copyBtnTag = extractTagByTestId(expandedColorHtml, "color-grade-copy-btn");
    const pasteBtnTag = extractTagByTestId(expandedColorHtml, "color-grade-paste-btn");
    expect(copyBtnTag).toContain("whitespace-nowrap");
    expect(pasteBtnTag).toContain("whitespace-nowrap");
    expect(expandedColorHtml).toContain('data-testid="powergrades-paste-mask"');

    // PowerGrades 2列カードのボタン文言が「適用」「全体適用」の非省略設計になっており「トラック...」切れを起こさない
    for (const still of BUILTIN_POWER_GRADES) {
      const applyBtnTag = extractTagByTestId(expandedColorHtml, `powergrade-apply-${still.id}`);
      const trackBtnTag = extractTagByTestId(
        expandedColorHtml,
        `powergrade-apply-track-${still.id}`,
      );
      expect(applyBtnTag).toContain("whitespace-nowrap");
      expect(trackBtnTag).toContain("whitespace-nowrap");
      expect(trackBtnTag).not.toContain("truncate");
    }
    expect(expandedColorHtml).toContain(">適用</button>");
    expect(expandedColorHtml).toContain(">全体適用</button>");
    expect(expandedColorHtml).not.toContain(">トラック全体</button>");

    // 折りたたみ見出しと「基準カット比較」ボタンが見切れない非折り返し構成になっている
    expect(expandedColorHtml).toContain("色合わせ・比較");
    expect(expandedColorHtml).toContain("映像計器（波形・パレード）");
    const compareRefBtnTag = extractTagByTestId(
      expandedColorHtml,
      "wipe-compare-reference-current",
    );
    expect(compareRefBtnTag).toContain("whitespace-nowrap");
    expect(compareRefBtnTag).not.toContain("truncate");
  });

  it("シナリオ 3: 字幕・タイトルタブのサブビュー切替バーが上部固定 (sticky) で、見出し・件数・タイムコードが2行に不自然折り返しされない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "字幕タイトルUX検証",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);
    const laptopStudio = buildMockStudio(project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
      playheadMs: 3450,
    });

    // 1. 字幕編集ビュー：上部切替バーが sticky top-0 z-10 で固定され、3ボタンが簡潔・非折り返し表記
    const editorHtml = renderToStaticMarkup(
      createElement(SubtitleInspectorTab, { studio: laptopStudio, initialView: "editor" }),
    );
    const subtabsTag = extractTagByTestId(editorHtml, "subtitle-inspector-subtabs");
    expect(subtabsTag).toContain("sticky");
    expect(subtabsTag).toContain("top-0");
    expect(subtabsTag).toContain("z-10");

    for (const tabId of [
      "subtitle-subtab-editor",
      "subtitle-subtab-autocap",
      "subtitle-subtab-templates",
    ]) {
      const btnTag = extractTagByTestId(editorHtml, tabId);
      expect(btnTag).toContain("whitespace-nowrap");
    }
    expect(editorHtml).toContain(">字幕</span>");
    expect(editorHtml).toContain(">音声同期</span>");
    expect(editorHtml).toContain(">タイトル</span>");

    // 2. タイトルテンプレートビュー：見出し・全10件バッジ・TC表示がすべて whitespace-nowrap shrink-0 で折り返さない
    const templatesHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: laptopStudio,
        initialTab: "subtitle",
        initialSubtitleView: "templates",
      }),
    );
    const headingTag = extractTagByTestId(templatesHtml, "title-templates-heading");
    const countTag = extractTagByTestId(templatesHtml, "title-templates-count-badge");
    const tcTag = extractTagByTestId(templatesHtml, "title-playhead-readout");

    expect(headingTag).toContain("whitespace-nowrap");
    expect(headingTag).toContain("shrink-0");
    expect(countTag).toContain("whitespace-nowrap");
    expect(countTag).toContain("shrink-0");
    expect(tcTag).toContain("whitespace-nowrap");
    expect(tcTag).toContain("shrink-0");
    expect(templatesHtml).toContain("全 10 件");
    expect(templatesHtml).toContain("TC 00:03.45");
  });
});
