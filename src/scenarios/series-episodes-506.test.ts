import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  buildDemoSeriesHubSnapshot,
  canShareSeriesSettings,
  computeDuplicateProjectTitles,
  formatTopBarSeriesSummary,
  groupProjectsBySeriesEpisodes,
  isStandaloneProject,
} from "../features/project/seriesProductionModel";
import { OpenProjectModal } from "../features/topbar/OpenProjectModal";
import {
  countProjectsForFilter,
  filterProjectHubEntries,
} from "../features/topbar/projectHubModel";
import { SaveProjectModal } from "../features/topbar/SaveProjectModal";
import { TopBar } from "../features/topbar/TopBar";
import type {
  ProjectHubSnapshotDto_Serialize,
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = vi.fn();
  const asyncNoop = vi.fn(async () => {});
  const asyncNull = vi.fn(async () => null);
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.22",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "photo",
    activeStudioMode: "photo",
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
    previewScale: "full",
    setPreviewScale: noop,
    selectedTrackId: null,
    selectedClipId: null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: [],
    mediaPool: [],
    mediaThumbUrls: new Map(),
    compactDrawer: "media",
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
    exportPhotoImage: asyncNull,
    exportPhotoPsd: asyncNull,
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
    exportSubtitlesSrt: async () => "",
    exportTimelineVideo: asyncNull,
    ...overrides,
  };
}

describe("Issue #506: シリーズの各話管理・本編/予告の区別・話順変更/改名耐性・単発後方互換", () => {
  it("同名作品（本編・予告・第2話・単発広告）を一目で区別し、シリーズ別／単発のみで絞り込みできる", async () => {
    const hub: ProjectHubSnapshotDto_Serialize = buildDemoSeriesHubSnapshot();

    // 同じ題名「春の新作」が 4 件（第1話本編・第1話予告・第2話本編・単発広告）存在する
    const dupTitles = computeDuplicateProjectTitles(hub.projects);
    expect(dupTitles.has("春の新作")).toBe(true);

    // すべて・単発のみ・シリーズ別カウントが正確
    expect(countProjectsForFilter(hub.projects, { kind: "all" })).toBe(6);
    expect(countProjectsForFilter(hub.projects, { kind: "standalone" })).toBe(2);
    expect(countProjectsForFilter(hub.projects, { kind: "series", seriesId: "series_0001" })).toBe(
      3,
    );
    expect(countProjectsForFilter(hub.projects, { kind: "series", seriesId: "series_0002" })).toBe(
      1,
    );

    // 検索で「予告」「第2話」「単発」のどれでも的確にヒットする
    const trailers = filterProjectHubEntries(hub.projects, { kind: "all" }, "予告");
    expect(trailers).toHaveLength(1);
    expect(trailers[0].productionContext?.deliverableKind).toBe("trailer");
    expect(trailers[0].productionContext?.episodeNumber).toBe(1);

    const ep2Works = filterProjectHubEntries(hub.projects, { kind: "all" }, "第2話");
    expect(ep2Works).toHaveLength(1);
    expect(ep2Works[0].productionContext?.episodeTitle).toBe("工房の灯り");

    // シリーズ別ビューは話順（第1話→第2話）かつ話内は本編→予告の順に並ぶ
    const seriesA = hub.series[0];
    const grouped = groupProjectsBySeriesEpisodes(seriesA, hub.projects);
    expect(grouped.episodeBuckets).toHaveLength(2);
    expect(grouped.episodeBuckets[0].episode.episodeNumber).toBe(1);
    expect(
      grouped.episodeBuckets[0].projects.map((p) => p.productionContext?.deliverableKind),
    ).toEqual(["main", "trailer"]);
    expect(grouped.episodeBuckets[1].episode.episodeNumber).toBe(2);
    expect(
      grouped.episodeBuckets[1].projects.map((p) => p.productionContext?.deliverableKind),
    ).toEqual(["main"]);

    // OpenProjectModal の「すべて」と「シリーズ別ボード」の両方が期待どおり描画される
    const client = createBrowserStudioClient({ initialProjectHub: hub });
    const opened = await client.openProject({ path: hub.projects[0].path });
    const timeline = await client.getTimeline(opened.id);
    const studio = buildMockStudio(opened, timeline, { projectHub: hub });

    const allViewHtml = renderToStaticMarkup(
      createElement(OpenProjectModal, {
        open: true,
        studio,
        snapshot: hub,
        onClose: vi.fn(),
      }),
    );
    expect(allViewHtml).toContain("単発のみ");
    expect(allViewHtml).toContain("シリーズ別");
    expect(allViewHtml).toContain("星屑の仕立て屋");
    expect(allViewHtml).toContain("第1話 · 旅立ちの朝");
    expect(allViewHtml).toContain("本編");
    expect(allViewHtml).toContain("予告");
    expect(allViewHtml).toContain("単発");
    expect(allViewHtml).toContain("共有範囲: 星屑の仕立て屋");

    const seriesBoardHtml = renderToStaticMarkup(
      createElement(OpenProjectModal, {
        open: true,
        studio,
        snapshot: hub,
        initialFilter: { kind: "series", seriesId: "series_0001" },
        onClose: vi.fn(),
      }),
    );
    expect(seriesBoardHtml).toContain("series-board-view");
    expect(seriesBoardHtml).toContain("この話を開く");
    expect(seriesBoardHtml).toContain("話を追加");
    expect(seriesBoardHtml).toContain("別シリーズ・単発案件とは厳格に分離");
  });

  it("話順変更・話の改名・シリーズ改名を行っても各話の中身と固有ID紐づけが入れ替わらず、別案件へ混ざらない", async () => {
    const client = createBrowserStudioClient();
    const createSeries = client.createProjectSeries;
    const addEpisode = client.addSeriesEpisode;
    const assignProduction = client.assignProjectProduction;
    const reorderEpisodes = client.reorderSeriesEpisodes;
    const renameEpisode = client.renameSeriesEpisode;
    const renameSeries = client.renameProjectSeries;
    if (
      !createSeries ||
      !addEpisode ||
      !assignProduction ||
      !reorderEpisodes ||
      !renameEpisode ||
      !renameSeries
    ) {
      throw new Error("Series API must be available on browser studio client");
    }

    const { series: seriesA } = await createSeries({ title: "シリーズA" });
    const { episode: ep1 } = await addEpisode({
      seriesId: seriesA.id,
      title: "旧・第1話",
      episodeNumber: 1,
    });
    const { episode: ep2 } = await addEpisode({
      seriesId: seriesA.id,
      title: "旧・第2話",
      episodeNumber: 2,
    });

    const { series: seriesB } = await createSeries({ title: "シリーズB・別案件" });
    const { episode: epB1 } = await addEpisode({
      seriesId: seriesB.id,
      title: "Bの第1話",
      episodeNumber: 1,
    });

    // 同名「春の新作」で 3 作品（シリーズA 第1話本編・第2話本編、シリーズB 第1話、単発広告）を作成・保存
    const projEp1 = await client.createProject({
      name: "春の新作",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    await client.addLayer({
      projectId: projEp1.id,
      name: "固有レイヤー_旧EP1",
      kind: "solid_fill",
      fillHex: "#1d4ed8",
    });
    const assignedEp1 = await assignProduction({
      projectId: projEp1.id,
      seriesId: seriesA.id,
      episodeId: ep1.id,
      deliverableKind: "main",
      shareSeriesSettings: true,
    });
    await client.saveProject({ projectId: projEp1.id, path: "/work/a-ep1.sht" });

    const projEp2 = await client.createProject({
      name: "春の新作",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    await client.addLayer({
      projectId: projEp2.id,
      name: "固有レイヤー_旧EP2",
      kind: "solid_fill",
      fillHex: "#059669",
    });
    const assignedEp2 = await assignProduction({
      projectId: projEp2.id,
      seriesId: seriesA.id,
      episodeId: ep2.id,
      deliverableKind: "trailer",
      shareSeriesSettings: true,
    });
    await client.saveProject({ projectId: projEp2.id, path: "/work/a-ep2.sht" });

    const projB = await client.createProject({
      name: "春の新作",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    await assignProduction({
      projectId: projB.id,
      seriesId: seriesB.id,
      episodeId: epB1.id,
      deliverableKind: "main",
      shareSeriesSettings: true,
    });
    await client.saveProject({ projectId: projB.id, path: "/work/b-ep1.sht" });

    const projStandalone = await client.createProject({
      name: "春の新作",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#141518" },
    });
    await client.addLayer({
      projectId: projStandalone.id,
      name: "固有レイヤー_単発広告",
      kind: "solid_fill",
      fillHex: "#7c3aed",
    });
    await client.saveProject({ projectId: projStandalone.id, path: "/work/standalone-ad.sht" });

    // 第1話と第2話の話順を入れ替え＋話の改名＋シリーズ改名
    await reorderEpisodes({
      seriesId: seriesA.id,
      orderedEpisodeIds: [ep2.id, ep1.id],
    });
    await renameEpisode({
      seriesId: seriesA.id,
      episodeId: ep2.id,
      newTitle: "新・第1話タイトル",
    });
    await renameEpisode({
      seriesId: seriesA.id,
      episodeId: ep1.id,
      newTitle: "新・第2話タイトル",
    });
    await renameSeries({
      seriesId: seriesA.id,
      newTitle: "シリーズA・改訂版",
    });

    // 開き直しても各話の中身（固有レイヤー）と productionUid / episodeId / 本編・予告の区別は不変
    const reopenedOldEp2 = await client.openProject({ path: "/work/a-ep2.sht" });
    expect(reopenedOldEp2.layers.some((l) => l.name === "固有レイヤー_旧EP2")).toBe(true);
    expect(reopenedOldEp2.productionContext?.productionUid).toBe(
      assignedEp2.productionContext?.productionUid,
    );
    expect(reopenedOldEp2.productionContext?.episodeId).toBe(ep2.id);
    expect(reopenedOldEp2.productionContext?.episodeOrder).toBe(1);
    expect(reopenedOldEp2.productionContext?.episodeNumber).toBe(1);
    expect(reopenedOldEp2.productionContext?.episodeTitle).toBe("新・第1話タイトル");
    expect(reopenedOldEp2.productionContext?.seriesTitle).toBe("シリーズA・改訂版");
    expect(reopenedOldEp2.productionContext?.deliverableKind).toBe("trailer");

    const reopenedOldEp1 = await client.openProject({ path: "/work/a-ep1.sht" });
    expect(reopenedOldEp1.layers.some((l) => l.name === "固有レイヤー_旧EP1")).toBe(true);
    expect(reopenedOldEp1.productionContext?.productionUid).toBe(
      assignedEp1.productionContext?.productionUid,
    );
    expect(reopenedOldEp1.productionContext?.episodeOrder).toBe(2);
    expect(reopenedOldEp1.productionContext?.deliverableKind).toBe("main");

    // 共有範囲の厳格な分離（シリーズA同士のみ共有、シリーズB・単発広告には混入しない）
    const reopenedB = await client.openProject({ path: "/work/b-ep1.sht" });
    const reopenedStandalone = await client.openProject({ path: "/work/standalone-ad.sht" });
    expect(
      canShareSeriesSettings(reopenedOldEp1.productionContext, reopenedOldEp2.productionContext),
    ).toBe(true);
    expect(
      canShareSeriesSettings(reopenedOldEp1.productionContext, reopenedB.productionContext),
    ).toBe(false);
    expect(
      canShareSeriesSettings(
        reopenedOldEp1.productionContext,
        reopenedStandalone.productionContext,
      ),
    ).toBe(false);
    expect(isStandaloneProject(reopenedStandalone.productionContext)).toBe(true);
  });

  it("単発動画はシリーズ未登録のまま保存でき、TopBar ではシリーズ作品だけ識別バッジを表示する", async () => {
    const hub = buildDemoSeriesHubSnapshot();
    const client = createBrowserStudioClient({ initialProjectHub: hub });

    // 新規の単発動画は productionContext なし
    const standalone = await client.createProject({
      name: "単発クライアントPR",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#141518" },
    });
    const standaloneTl = await client.getTimeline(standalone.id);
    expect(standalone.productionContext).toBeUndefined();
    expect(formatTopBarSeriesSummary(standalone.productionContext)).toBeNull();

    const standaloneStudio = buildMockStudio(standalone, standaloneTl, { projectHub: hub });

    // SaveProjectModal の既定は「単発作品（未登録）」でそのまま保存できる
    const saveHtml = renderToStaticMarkup(
      createElement(SaveProjectModal, {
        open: true,
        studio: standaloneStudio,
        snapshot: hub,
        onClose: vi.fn(),
      }),
    );
    expect(saveHtml).toContain("単発作品（未登録）");
    expect(saveHtml).toContain("シリーズ登録は不要");
    expect(saveHtml).toContain("既定の保存先に保存");

    // 単発時の TopBar には余計なシリーズバッジが出ない
    const standaloneTopBarHtml = renderToStaticMarkup(
      createElement(TopBar, { studio: standaloneStudio }),
    );
    expect(standaloneTopBarHtml).not.toContain("topbar-series-badge");

    // シリーズ作品を開いたときの TopBar には「シリーズ名 · 第N話 · 種別」の識別表示が出る
    const seriesWork = await client.openProject({ path: hub.projects[0].path });
    const seriesTl = await client.getTimeline(seriesWork.id);
    const seriesStudio = buildMockStudio(seriesWork, seriesTl, { projectHub: hub });
    const seriesTopBarHtml = renderToStaticMarkup(createElement(TopBar, { studio: seriesStudio }));
    expect(seriesTopBarHtml).toContain("topbar-series-badge");
    expect(seriesTopBarHtml).toContain("星屑の仕立て屋");
    expect(seriesTopBarHtml).toContain("第1話");
    expect(seriesTopBarHtml).toContain("本編");
  });
});
