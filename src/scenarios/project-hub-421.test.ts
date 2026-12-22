import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient, createTauriStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { OpenProjectModal } from "../features/topbar/OpenProjectModal";
import {
  buildDemoProjectHubSnapshot,
  computeDuplicateFileNames,
  countProjectsForFilter,
  filterProjectHubEntries,
} from "../features/topbar/projectHubModel";
import { SaveProjectModal } from "../features/topbar/SaveProjectModal";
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
      version: "0.0.19",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "photo",
    activeStudioMode: "photo",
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

describe("Issue #421: Project Hub — 既定の保存先・案件フォルダ・前回の作品・用途別ダイアログ分離", () => {
  it("6件の未閲覧広告案と2つの同名banner.shtを正しく検索・フィルタ・区別できる", () => {
    const hub = buildDemoProjectHubSnapshot();

    // 全8件（登録案件2件 + 既定保存先の広告案6件）
    expect(hub.projects).toHaveLength(8);
    expect(countProjectsForFilter(hub.projects, { kind: "default" })).toBe(6);
    expect(countProjectsForFilter(hub.projects, { kind: "recent" })).toBe(2);
    expect(
      countProjectsForFilter(hub.projects, { kind: "folder", folderId: "folder_client_a" }),
    ).toBe(1);
    expect(
      countProjectsForFilter(hub.projects, { kind: "folder", folderId: "folder_client_b" }),
    ).toBe(1);

    // 同名ファイル `banner.sht` が 2 フォルダに存在することを検知する
    const duplicates = computeDuplicateFileNames(hub.projects);
    expect(duplicates.has("banner.sht")).toBe(true);
    expect(duplicates.has("ad-plan-1.sht")).toBe(false);

    // キーワード検索でフォルダ名・作品名・ファイル名のどれでも絞り込める
    const onlyClientB = filterProjectHubEntries(hub.projects, { kind: "all" }, "Client B");
    expect(onlyClientB).toHaveLength(1);
    expect(onlyClientB[0].path).toBe(
      "/Users/studio/repos/client-b-brand-launch/spring/banners/banner.sht",
    );

    const onlyAdPlan4 = filterProjectHubEntries(hub.projects, { kind: "default" }, "お客様の声");
    expect(onlyAdPlan4).toHaveLength(1);
    expect(onlyAdPlan4[0].fileName).toBe("ad-plan-4.sht");
  });

  it("OpenProjectModal と SaveProjectModal が既定の保存先・前回の作品・同名区別バッジを描画する", async () => {
    const hub: ProjectHubSnapshotDto_Serialize = buildDemoProjectHubSnapshot();
    const client = createBrowserStudioClient({ initialProjectHub: hub });
    const project = await client.createProject({
      name: "春キャンペーン新規案",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#18191c" },
    });
    const timeline = await client.getTimeline(project.id);
    const studio = buildMockStudio(project, timeline, { projectHub: hub });

    const openHtml = renderToStaticMarkup(
      createElement(OpenProjectModal, {
        open: true,
        studio,
        snapshot: hub,
        onClose: vi.fn(),
      }),
    );

    expect(openHtml).toContain("プロジェクトを開く");
    expect(openHtml).toContain("既定の保存先");
    expect(openHtml).toContain("/Users/studio/Documents/Shitateya/Projects");
    expect(openHtml).toContain("前回の作品");
    expect(openHtml).toContain("続きから開く");
    expect(openHtml).toContain("Client A 春キャンペーン (Git)");
    expect(openHtml).toContain("Client B 新商品ローンチ");
    expect(openHtml).toContain("同名ファイル区別中");
    expect(openHtml).toContain("広告案1_価格訴求インパクト");
    expect(openHtml).toContain("広告案6_SNSカルーセル表紙");
    expect(openHtml).toContain("別の場所からファイルを選択...");

    const saveHtml = renderToStaticMarkup(
      createElement(SaveProjectModal, {
        open: true,
        studio,
        snapshot: hub,
        onClose: vi.fn(),
      }),
    );

    expect(saveHtml).toContain("新しい作品を保存");
    expect(saveHtml).toContain("/Users/studio/Documents/Shitateya/Projects");
    expect(saveHtml).toContain("春キャンペーン新規案.sht");
    expect(saveHtml).toContain("既定の保存先に保存");
    expect(saveHtml).toContain("今回だけ別の場所に保存...");
    expect(saveHtml).toContain("既定の保存先は変更されません");
  });

  it("既定の保存先変更・一時保存分離・案件フォルダ登録/解除・元パス上書き・用途別ダイアログ分離が成立する", async () => {
    const client = createBrowserStudioClient();

    // 1. 既定の保存先を変更
    const updatedHub = await client.setDefaultProjectsDir?.({ dir: "/studio/default-projects" });
    expect(updatedHub?.defaultProjectsDir).toBe("/studio/default-projects");
    expect(updatedHub?.defaultProjectsDirIsCustom).toBe(true);

    // 2. 新規作品の既定パス解決は defaultProjectsDir に収まる
    const resolvedDefault = await client.resolveNewProjectSavePath?.({
      requestedPath: null,
      projectName: "広告案X",
    });
    expect(resolvedDefault).toBe("/studio/default-projects/広告案X.sht");

    // 3. チーム管理の案件フォルダを登録し、その中の作品を元のパスのまま保存する
    const afterRegister = await client.addRegisteredProjectFolder?.({
      path: "/team/client-a-repo",
      label: "Client A 案件",
    });
    expect(afterRegister?.registeredFolders).toHaveLength(1);
    const folderId = afterRegister?.registeredFolders[0]?.id ?? "";

    const opened = await client.openProject({ path: "/team/client-a-repo/ads/banner.sht" });
    expect(opened.filePath).toBe("/team/client-a-repo/ads/banner.sht");
    const savedInPlace = await client.saveProject({
      projectId: opened.id,
      path: opened.filePath ?? "/team/client-a-repo/ads/banner.sht",
    });
    expect(savedInPlace.filePath).toBe("/team/client-a-repo/ads/banner.sht");

    // 4. 今回だけ別の場所に保存しても既定の保存先は一切変わらない
    await client.pickFilePath({
      title: "今回だけ別の場所に保存",
      save: true,
      defaultName: "/tmp/one-off/special.sht",
      dialogKind: "project_save",
    });
    const hubAfterOneOff = await client.getProjectHub?.();
    expect(hubAfterOneOff?.defaultProjectsDir).toBe("/studio/default-projects");
    expect(hubAfterOneOff?.dialogDirs.projectSave).toBe("/tmp/one-off");
    expect(hubAfterOneOff?.lastOpenedProjectPath).toBe("/team/client-a-repo/ads/banner.sht");

    // 5. 素材読み込みや完成ファイル書き出しのフォルダ変更が project_open や既定の保存先に影響しない
    await client.setDialogDir?.({ kind: "project_open", dir: "/work/browse-projects" });
    await client.setDialogDir?.({ kind: "media_import", dir: "/photos/raw-shoot" });
    await client.setDialogDir?.({ kind: "export_output", dir: "/exports/mp4-final" });

    expect(await client.getDialogDir?.({ kind: "project_open" })).toBe("/work/browse-projects");
    expect(await client.getDialogDir?.({ kind: "project_save" })).toBe("/tmp/one-off");
    expect(await client.getDialogDir?.({ kind: "media_import" })).toBe("/photos/raw-shoot");
    expect(await client.getDialogDir?.({ kind: "export_output" })).toBe("/exports/mp4-final");
    expect((await client.getProjectHub?.())?.defaultProjectsDir).toBe("/studio/default-projects");

    // 6. 案件フォルダの登録解除
    const afterRemove = await client.removeRegisteredProjectFolder?.({ folderIdOrPath: folderId });
    expect(afterRemove?.registeredFolders).toHaveLength(0);
  });

  it("Tauri クライアントは8つの Project Hub IPC コマンドをそのまま委譲する", async () => {
    const demoHub = buildDemoProjectHubSnapshot();
    const mockCommands = {
      getProjectHub: vi.fn(async () => demoHub),
      setDefaultProjectsDir: vi.fn(async () => demoHub),
      addRegisteredProjectFolder: vi.fn(async () => demoHub),
      removeRegisteredProjectFolder: vi.fn(async () => demoHub),
      recordRecentProject: vi.fn(async () => demoHub),
      getDialogDir: vi.fn(async () => "/photos/shoot"),
      setDialogDir: vi.fn(async () => demoHub.dialogDirs),
      resolveNewProjectSavePath: vi.fn(
        async () => "/Users/studio/Documents/Shitateya/Projects/new.sht",
      ),
    };
    const tauriClient = createTauriStudioClient(mockCommands as never);

    expect((await tauriClient.getProjectHub?.())?.projects).toHaveLength(8);
    await tauriClient.setDefaultProjectsDir?.({ dir: "/custom" });
    await tauriClient.addRegisteredProjectFolder?.({ path: "/client", label: "Client" });
    await tauriClient.removeRegisteredProjectFolder?.({ folderIdOrPath: "folder_1" });
    await tauriClient.recordRecentProject?.({ path: "/client/a.sht", title: "A" });
    expect(await tauriClient.getDialogDir?.({ kind: "media_import" })).toBe("/photos/shoot");
    await tauriClient.setDialogDir?.({ kind: "export_output", dir: "/exports" });
    expect(
      await tauriClient.resolveNewProjectSavePath?.({ requestedPath: null, projectName: "new" }),
    ).toBe("/Users/studio/Documents/Shitateya/Projects/new.sht");

    expect(mockCommands.getProjectHub).toHaveBeenCalledTimes(1);
    expect(mockCommands.setDefaultProjectsDir).toHaveBeenCalledWith({ dir: "/custom" });
    expect(mockCommands.addRegisteredProjectFolder).toHaveBeenCalledWith({
      path: "/client",
      label: "Client",
    });
    expect(mockCommands.removeRegisteredProjectFolder).toHaveBeenCalledWith({
      folderIdOrPath: "folder_1",
    });
    expect(mockCommands.recordRecentProject).toHaveBeenCalledWith({
      path: "/client/a.sht",
      title: "A",
    });
    expect(mockCommands.getDialogDir).toHaveBeenCalledWith({ kind: "media_import" });
    expect(mockCommands.setDialogDir).toHaveBeenCalledWith({
      kind: "export_output",
      dir: "/exports",
    });
  });
});
