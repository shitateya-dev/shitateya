import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  assetLibraryActions,
  buildAiReferenceHandoffText,
  createBrowserAssetLibraryClient,
  createSeedLibraryEntries,
  extractLibraryTagCounts,
  filterAssetLibraryEntries,
  getAssetLibraryState,
  SharedAssetLibraryModal,
} from "../features/library";
import { TopBar } from "../features/topbar/TopBar";
import type {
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
      version: "0.0.18",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "photo",
    activeStudioMode: overrides.activeStudioMode ?? "photo",
    density: overrides.density ?? "laptop",
    viewportWidth: overrides.viewportWidth ?? 1280,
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
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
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
    loopPlayback: false,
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
    mediaAssets: project.mediaPool,
    mediaPool: project.mediaPool.map((asset) => ({
      id: asset.id,
      name: asset.name,
      kind:
        asset.kind === "model3d"
          ? "model3d"
          : asset.kind === "video"
            ? "video"
            : asset.kind === "audio"
              ? "audio"
              : "photo",
      assetKind: asset.kind,
      sourcePath: asset.path,
      durationMs: asset.durationMs ?? 5000,
      suggestedTrackKind: asset.kind === "audio" ? "audio_bgm" : "video",
      accentHex: "#4b8df8",
    })),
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
    toggleTrackMute: asyncNoop,
    toggleTrackSolo: asyncNoop,
    toggleTrackVisible: asyncNoop,
    moveTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    splitTimelineClip: asyncNoop,
    splitClipAtPlayhead: asyncNoop,
    removeTimelineClip: asyncNoop,
    removeSelectedTimelineClip: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    updateClipAdjustment: asyncNoop,
    batchUpdateClipAdjustments: asyncNoop,
    setSelectedClipTransition: asyncNoop,
    setClipBlendMode: asyncNoop,
    upsertClipKeyframe: asyncNoop,
    updateClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    addClipEffect: asyncNoop,
    removeClipEffect: asyncNoop,
    upsertDuckingRule: asyncNoop,
    setAudioMixPreset: asyncNoop,
    upsertSubtitleCue: asyncNoop,
    removeSubtitleCue: asyncNoop,
    importSubtitlesSrt: asyncNoop,
    exportSubtitlesSrt: asyncNull,
    exportTimelineVideo: asyncNull,
    ...overrides,
  };
}

afterEach(() => {
  assetLibraryActions.resetStore();
});

describe("共有素材ライブラリー GUI・AIレシピ参照・作品取込シナリオ (Issue #362)", () => {
  it("シナリオ 1: 種別 (3Dモデル/画像/音声)・日本語キーワード (スピーカー/ガラス)・タグ・最低評価で横断検索と絞り込みができる", async () => {
    const libraryClient = createBrowserAssetLibraryClient({
      initialEntries: createSeedLibraryEntries(),
    });
    assetLibraryActions.resetStore(libraryClient);

    const loaded = await assetLibraryActions.loadEntries();
    expect(loaded).toHaveLength(4);
    expect(loaded.every((entry) => entry.thumbnailUri?.startsWith("data:image/svg+xml"))).toBe(
      true,
    );

    const models3d = filterAssetLibraryEntries(loaded, {
      text: "",
      kind: "model3d",
      tag: null,
      minRating: 0,
      sortBy: "updated_desc",
    });
    expect(models3d.map((e) => e.id)).toEqual(["lib_bt_speaker_01", "lib_desk_lamp_02"]);

    const images = filterAssetLibraryEntries(loaded, {
      text: "",
      kind: "image",
      tag: null,
      minRating: 0,
      sortBy: "updated_desc",
    });
    expect(images.map((e) => e.id)).toEqual(["lib_neon_city_03"]);

    const audios = filterAssetLibraryEntries(loaded, {
      text: "",
      kind: "audio",
      tag: null,
      minRating: 0,
      sortBy: "updated_desc",
    });
    expect(audios.map((e) => e.id)).toEqual(["lib_cinematic_bgm_04"]);

    const speakerHits = filterAssetLibraryEntries(loaded, {
      text: "スピーカー",
      kind: "all",
      tag: null,
      minRating: 0,
      sortBy: "updated_desc",
    });
    expect(speakerHits).toHaveLength(1);
    expect(speakerHits[0].id).toBe("lib_bt_speaker_01");

    const glassHits = filterAssetLibraryEntries(loaded, {
      text: "ガラス",
      kind: "all",
      tag: null,
      minRating: 0,
      sortBy: "updated_desc",
    });
    expect(glassHits).toHaveLength(1);
    expect(glassHits[0].id).toBe("lib_desk_lamp_02");

    const tagHits = filterAssetLibraryEntries(loaded, {
      text: "",
      kind: "all",
      tag: "解説向け",
      minRating: 0,
      sortBy: "updated_desc",
    });
    expect(tagHits.map((e) => e.id)).toEqual(["lib_cinematic_bgm_04"]);

    const fiveStarOnly = filterAssetLibraryEntries(loaded, {
      text: "",
      kind: "all",
      tag: null,
      minRating: 5,
      sortBy: "rating_desc",
    });
    expect(fiveStarOnly).toHaveLength(3);
    expect(fiveStarOnly.every((e) => e.recipe.rating === 5)).toBe(true);

    const tagSummary = extractLibraryTagCounts(loaded);
    expect(tagSummary.some((item) => item.tag === "3Dモデル" && item.count === 2)).toBe(true);
  });

  it("シナリオ 2: 現在の作品素材を Python trimesh スクリプトと日本語品質メモ付きで登録すると即座に永続化され検索へ現れる", async () => {
    const libraryClient = createBrowserAssetLibraryClient({
      initialEntries: createSeedLibraryEntries(),
    });
    assetLibraryActions.resetStore(libraryClient);
    await assetLibraryActions.loadEntries();

    const pythonScript = [
      "import trimesh",
      "barrel = trimesh.creation.cylinder(radius=0.042, height=0.095, sections=64)",
      'barrel.export("cinema_prime_lens.glb")',
    ].join("\n");

    const saved = await assetLibraryActions.saveEntry({
      sourcePath: "local://cinema_prime_lens.glb",
      title: "シネマ単焦点レンズ 50mm (GLB)",
      kind: "model3d",
      language: "python",
      script: pythonScript,
      prompt: "黒アルマイト鏡筒とローレット刻みを持つ50mm単焦点レンズをGLBで生成",
      styleSummary: "マット黒金属＋真鍮フォーカス目盛りリングのハイエンド光学機材デザイン",
      qualityNotes:
        "レンズ鏡筒は 64 セグメント以上、前玉ガラスの反射率とローレット溝を明瞭に保つ。",
      tags: ["3Dモデル", "カメラ", "光学", "金属質感"],
      rating: 5,
      sourceProject: "カメラ紹介レビュー動画",
    });

    expect(saved).not.toBeNull();
    expect(saved?.kind).toBe("model3d");
    expect(saved?.recipe.script).toBe(pythonScript);
    expect(saved?.usedInProjects).toContain("カメラ紹介レビュー動画");

    const state = getAssetLibraryState();
    expect(state.entries).toHaveLength(5);
    expect(state.selectedEntryId).toBe(saved?.id);
    expect(state.statusBanner?.tone).toBe("success");

    const queried = await libraryClient.listEntries({ text: "単焦点レンズ", kind: "model3d" });
    expect(queried).toHaveLength(1);
    expect(queried[0].id).toBe(saved?.id);
    expect(queried[0].recipe.qualityNotes).toContain("64 セグメント");
  });

  it("シナリオ 3: AI参照レシピのコピー用テキストがタイトル・テイスト・品質メモ・3D仕様・Pythonスクリプト原文を欠落なく含む", async () => {
    const libraryClient = createBrowserAssetLibraryClient({
      initialEntries: createSeedLibraryEntries(),
    });
    const speaker = await libraryClient.getEntry("lib_bt_speaker_01");
    const handoff = buildAiReferenceHandoffText(speaker);

    expect(handoff).toContain("【Shitateya 共有素材ライブラリー参照レシピ】");
    expect(handoff).toContain(speaker.title);
    expect(handoff).toContain(speaker.recipe.styleSummary);
    expect(handoff).toContain(speaker.recipe.qualityNotes);
    expect(handoff).toContain("GLB");
    expect(handoff).toContain("8,420");
    expect(handoff).toContain("12,480");
    expect(handoff).toContain("0.18 × 0.09 × 0.07");
    expect(handoff).toContain("```python");
    expect(handoff).toContain(speaker.recipe.script ?? "");
  });

  it("シナリオ 4: 別作品へのワンクリック取り込みで使用作品履歴とプロジェクト素材一覧が更新され、品質メモ編集・削除も永続化する", async () => {
    const studioClient = createBrowserStudioClient();
    const project = await studioClient.createProject({
      name: "新製品プロモ動画_2026冬",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await studioClient.getTimeline(project.id);
    expect(project.mediaPool).toHaveLength(0);

    const libraryClient = createBrowserAssetLibraryClient({
      initialEntries: createSeedLibraryEntries(),
    });
    assetLibraryActions.resetStore(libraryClient);
    await assetLibraryActions.loadEntries();

    // 1. 共有素材を新作品へ取り込み
    const imported = await assetLibraryActions.importEntryToProject({
      projectId: project.id,
      projectName: project.name,
      entryId: "lib_desk_lamp_02",
    });
    expect(imported).not.toBeNull();
    expect(imported?.entry.usedInProjects).toContain("新製品プロモ動画_2026冬");

    const addedMedia = await studioClient.addMediaAssets({
      projectId: project.id,
      paths: [imported?.importedPath ?? ""],
    });
    expect(addedMedia.project.mediaPool).toHaveLength(1);
    expect(addedMedia.project.mediaPool[0].kind).toBe("model3d");
    expect(addedMedia.project.mediaPool[0].name).toBe("studio_desk_lamp.gltf");

    // 2. 品質メモをインライン編集して永続化を確認
    const editedNotes =
      "フロストガラス透過率 0.74・3000K 暖色発光コア。カメラ近接でもエッジ破綻なし。";
    const updated = await assetLibraryActions.updateEntry({
      entryId: "lib_desk_lamp_02",
      qualityNotes: editedNotes,
      tags: ["3Dモデル", "照明", "ガラス", "承認済"],
    });
    expect(updated?.recipe.qualityNotes).toBe(editedNotes);
    const reloadedLamp = await libraryClient.getEntry("lib_desk_lamp_02");
    expect(reloadedLamp.recipe.qualityNotes).toBe(editedNotes);
    expect(reloadedLamp.recipe.tags).toContain("承認済");

    // 3. TopBar と SharedAssetLibraryModal の描画契約を検証
    const studio = buildMockStudio(addedMedia.project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
    });
    const topBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio,
        activeStudioMode: "scene3d",
        assetLibraryOpen: true,
      }),
    );
    expect(topBarHtml).toContain('data-testid="topbar-asset-library-btn"');
    expect(topBarHtml).toContain("共有ライブラリー");

    const modalHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio,
        onClose: () => {},
      }),
    );
    expect(modalHtml).toContain('data-testid="asset-library-modal"');
    expect(modalHtml).toContain('data-testid="asset-library-recipe-card"');
    expect(modalHtml).toContain("レシピ一式をコピー");
    expect(modalHtml).toContain("この作品へ取り込む");
    expect(modalHtml).toContain("スタジオ卓上ランプ (GLTF)");
    expect(modalHtml).toContain(editedNotes);

    // 4. ライブラリー項目の削除が反映されること
    const deleted = await assetLibraryActions.deleteEntry("lib_neon_city_03");
    expect(deleted).toBe(true);
    expect(getAssetLibraryState().entries.some((e) => e.id === "lib_neon_city_03")).toBe(false);
    const remaining = await libraryClient.listEntries(null);
    expect(remaining).toHaveLength(3);
  });
});
