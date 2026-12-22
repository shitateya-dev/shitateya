import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { MediaPoolItem } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { MediaPool } from "../features/timeline/MediaPool";
import {
  getMediaAssetMeta,
  getMediaAssetMetaMap,
  MEDIA_ASSET_META_STORAGE_KEY,
  type MediaMetaStorageLike,
  mediaAssetMetaActions,
  resetMediaAssetMetaStore,
} from "../features/timeline/mediaAssetMetaStore";
import {
  computeAssetUsageCounts,
  computeSmartBinCounts,
  filterAndSortMediaAssets,
  type MediaAssetMetadata,
} from "../features/timeline/mediaPoolSmartBins";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function createMemoryStorage(): MediaMetaStorageLike & { dump(): Record<string, string> } {
  const backing = new Map<string, string>();
  return {
    getItem(key: string) {
      return backing.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      backing.set(key, value);
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    dump() {
      return Object.fromEntries(backing.entries());
    },
  };
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  mediaPool: MediaPoolItem[],
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.10",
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
    mediaPool,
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

function createSampleMediaPool(): MediaPoolItem[] {
  return [
    {
      id: "asset_vid_4k",
      name: "01_Opening_4K.mp4",
      kind: "video",
      sourcePath: "/studio/footage/opening_4k.mp4",
      durationMs: 12000,
      width: 3840,
      height: 2160,
      resolution: "3840×2160 · 60fps",
      suggestedTrackKind: "video",
      accentHex: "#3b82c4",
    },
    {
      id: "asset_vid_hd",
      name: "02_Interview_A.mp4",
      kind: "video",
      sourcePath: "/studio/footage/interview_a.mp4",
      durationMs: 24000,
      width: 1920,
      height: 1080,
      resolution: "1920×1080 · 30fps",
      suggestedTrackKind: "video",
      accentHex: "#3b82c4",
    },
    {
      id: "asset_photo_banner",
      name: "03_Product_KeyVisual.png",
      kind: "photo",
      sourcePath: "/studio/stills/product_keyvisual.png",
      durationMs: 5000,
      width: 2560,
      height: 1440,
      resolution: "2560×1440",
      suggestedTrackKind: "video",
      accentHex: "#8a63c6",
    },
    {
      id: "asset_psd_title",
      name: "04_TitleCard.psd",
      kind: "composite",
      sourcePath: "/studio/design/title_card.psd",
      durationMs: 4000,
      resolution: "1280×720 · PSD",
      suggestedTrackKind: "video",
      accentHex: "#c4a7ff",
    },
    {
      id: "asset_audio_bgm",
      name: "05_MainTheme.wav",
      kind: "audio",
      sourcePath: "/studio/audio/main_theme.wav",
      durationMs: 45000,
      suggestedTrackKind: "audio_bgm",
      accentHex: "#3da072",
    },
    {
      id: "asset_3d_logo",
      name: "06_LogoMesh.glb",
      kind: "model3d",
      sourcePath: "/studio/models/logo_mesh.glb",
      durationMs: 6000,
      suggestedTrackKind: "video",
      accentHex: "#f59e0b",
    },
    {
      id: "asset_missing_clip",
      name: "07_DeletedCut.mov",
      kind: "video",
      sourcePath: "/studio/footage/deleted_cut.mov",
      durationMs: 8000,
      width: 1920,
      height: 1080,
      resolution: "1920×1080",
      suggestedTrackKind: "video",
      accentHex: "#3b82c4",
      isMissing: true,
    },
  ];
}

async function createTimelineWithUsageFixture() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Smart Bins Production",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });

  // タイムラインへ Opening_4K を 2 回、Product_KeyVisual を 1 回、MainTheme を 1 回配置
  let timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v1",
    items: [
      { sourcePath: "/studio/footage/opening_4k.mp4", name: "Opening Cut 1", durationMs: 4000 },
      { sourcePath: "/studio/stills/product_keyvisual.png", name: "Key Visual", durationMs: 3000 },
      { sourcePath: "/studio/footage/opening_4k.mp4", name: "Opening Reprise", durationMs: 4000 },
    ],
    placementMode: "append",
  });

  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_bgm",
    items: [{ sourcePath: "/studio/audio/main_theme.wav", name: "Main BGM", durationMs: 11000 }],
    placementMode: "append",
  });

  return { project, timeline };
}

describe("メディアプール スマートビン・検索・色ラベル・使用回数 利用者シナリオ (Issue #176)", () => {
  afterEach(() => {
    resetMediaAssetMetaStore({ clearStorage: true });
  });

  it("シナリオ 1: スマートビンが 動画/写真/音声/3D/未使用/リンク切れ を正確に自動分類しタイムライン使用回数を集計する", async () => {
    const { timeline } = await createTimelineWithUsageFixture();
    const assets = createSampleMediaPool();

    const usageCounts = computeAssetUsageCounts(assets, timeline.tracks);
    expect(usageCounts).toEqual({
      asset_vid_4k: 2,
      asset_vid_hd: 0,
      asset_photo_banner: 1,
      asset_psd_title: 0,
      asset_audio_bgm: 1,
      asset_3d_logo: 0,
      asset_missing_clip: 0,
    });

    const missingIds = new Set<string>(["asset_missing_clip"]);
    const binCounts = computeSmartBinCounts(assets, usageCounts, missingIds);
    expect(binCounts).toEqual({
      all: 7,
      video: 3, // asset_vid_4k, asset_vid_hd, asset_missing_clip
      photo: 2, // asset_photo_banner, asset_psd_title
      audio: 1, // asset_audio_bgm
      model3d: 1, // asset_3d_logo
      unused: 4, // asset_vid_hd, asset_psd_title, asset_3d_logo, asset_missing_clip
      missing: 1, // asset_missing_clip
    });

    expect(
      filterAndSortMediaAssets(assets, { smartBin: "video" }, {}, usageCounts, missingIds).map(
        (a) => a.id,
      ),
    ).toEqual(["asset_vid_4k", "asset_vid_hd", "asset_missing_clip"]);

    expect(
      filterAndSortMediaAssets(assets, { smartBin: "photo" }, {}, usageCounts, missingIds).map(
        (a) => a.id,
      ),
    ).toEqual(["asset_photo_banner", "asset_psd_title"]);

    expect(
      filterAndSortMediaAssets(assets, { smartBin: "audio" }, {}, usageCounts, missingIds).map(
        (a) => a.id,
      ),
    ).toEqual(["asset_audio_bgm"]);

    expect(
      filterAndSortMediaAssets(assets, { smartBin: "model3d" }, {}, usageCounts, missingIds).map(
        (a) => a.id,
      ),
    ).toEqual(["asset_3d_logo"]);

    expect(
      filterAndSortMediaAssets(assets, { smartBin: "unused" }, {}, usageCounts, missingIds).map(
        (a) => a.id,
      ),
    ).toEqual(["asset_vid_hd", "asset_psd_title", "asset_3d_logo", "asset_missing_clip"]);

    expect(
      filterAndSortMediaAssets(assets, { smartBin: "missing" }, {}, usageCounts, missingIds).map(
        (a) => a.id,
      ),
    ).toEqual(["asset_missing_clip"]);
  });

  it("シナリオ 2: キーワード検索・色ラベル絞込と 名前/長さ/解像度/種別/使用回数 の決定的な並び替え", async () => {
    const { timeline } = await createTimelineWithUsageFixture();
    const assets = createSampleMediaPool();
    const usageCounts = computeAssetUsageCounts(assets, timeline.tracks);

    const metadataMap: Record<string, MediaAssetMetadata> = {
      asset_vid_4k: { colorLabel: "red", tags: ["OP", "4K"], note: "冒頭タイトル背景" },
      asset_vid_hd: { colorLabel: "blue", tags: ["インタビュー"], note: "CEO 対談カット" },
      asset_photo_banner: { colorLabel: "red", tags: ["サムネ", "OP"], note: "商品ヒーロー静止画" },
      asset_3d_logo: { colorLabel: "purple", tags: ["3Dロゴ"], note: "エンディング回転ロゴ" },
    };

    // 色ラベル絞込（red のみ）
    expect(
      filterAndSortMediaAssets(assets, { colorLabel: "red" }, metadataMap, usageCounts).map(
        (a) => a.id,
      ),
    ).toEqual(["asset_vid_4k", "asset_photo_banner"]);

    // キーワード（メモ＋タグ横断・スペース区切り AND 検索）＋色ラベル併用
    expect(
      filterAndSortMediaAssets(
        assets,
        { keyword: "OP ヒーロー", colorLabel: "red" },
        metadataMap,
        usageCounts,
      ).map((a) => a.id),
    ).toEqual(["asset_photo_banner"]);

    // パス文字列検索
    expect(
      filterAndSortMediaAssets(assets, { keyword: "models/logo" }, metadataMap, usageCounts).map(
        (a) => a.id,
      ),
    ).toEqual(["asset_3d_logo"]);

    // 解像度降順（4K 3840x2160 > WQHD 2560x1440 > FHD 1920x1080 x2 > HD 1280x720 > 解像度なし x2）
    expect(
      filterAndSortMediaAssets(
        assets,
        { sortBy: "resolution", sortDirection: "desc" },
        metadataMap,
        usageCounts,
      ).map((a) => a.id),
    ).toEqual([
      "asset_vid_4k",
      "asset_photo_banner",
      "asset_missing_clip",
      "asset_vid_hd",
      "asset_psd_title",
      "asset_3d_logo",
      "asset_audio_bgm",
    ]);

    // 長さ昇順（4s < 5s < 6s < 8s < 12s < 24s < 45s）
    expect(
      filterAndSortMediaAssets(
        assets,
        { sortBy: "duration", sortDirection: "asc" },
        metadataMap,
        usageCounts,
      ).map((a) => a.id),
    ).toEqual([
      "asset_psd_title",
      "asset_photo_banner",
      "asset_3d_logo",
      "asset_missing_clip",
      "asset_vid_4k",
      "asset_vid_hd",
      "asset_audio_bgm",
    ]);

    // 使用回数降順（×2 → ×1 [名前降順で 05 → 03] → 未使用）
    expect(
      filterAndSortMediaAssets(
        assets,
        { sortBy: "usage", sortDirection: "desc" },
        metadataMap,
        usageCounts,
      ).map((a) => a.id),
    ).toEqual([
      "asset_vid_4k",
      "asset_audio_bgm",
      "asset_photo_banner",
      "asset_missing_clip",
      "asset_3d_logo",
      "asset_psd_title",
      "asset_vid_hd",
    ]);

    // 名前昇順
    expect(
      filterAndSortMediaAssets(
        assets,
        { sortBy: "name", sortDirection: "asc" },
        metadataMap,
        usageCounts,
      ).map((a) => a.id),
    ).toEqual([
      "asset_vid_4k",
      "asset_vid_hd",
      "asset_photo_banner",
      "asset_psd_title",
      "asset_audio_bgm",
      "asset_3d_logo",
      "asset_missing_clip",
    ]);
  });

  it("シナリオ 3: 色ラベルと検索メモの保存がストレージとスマートビン切替・再描画を通じて MediaPool UI に保持される", async () => {
    const { project, timeline } = await createTimelineWithUsageFixture();
    const assets = createSampleMediaPool();
    const storage = createMemoryStorage();

    // 色ラベル・タグ・検索メモを設定し永続化
    mediaAssetMetaActions.setAssetColorLabel("asset_vid_4k", "cyan", storage);
    mediaAssetMetaActions.setAssetTags("asset_vid_4k", ["OP", "採用カット"], storage);
    mediaAssetMetaActions.setAssetNote("asset_vid_4k", "冒頭ドローン空撮", storage);

    expect(storage.getItem(MEDIA_ASSET_META_STORAGE_KEY)).toContain("冒頭ドローン空撮");

    // ストアを一度初期化し、永続ストレージから復元しても保持されること
    resetMediaAssetMetaStore({ clearStorage: false, storage });
    expect(getMediaAssetMeta("asset_vid_4k").colorLabel).toBe("none");

    mediaAssetMetaActions.hydrateFromStorage(storage);
    expect(getMediaAssetMeta("asset_vid_4k")).toEqual({
      colorLabel: "cyan",
      tags: ["OP", "採用カット"],
      note: "冒頭ドローン空撮",
    });
    expect(Object.keys(getMediaAssetMetaMap())).toEqual(["asset_vid_4k"]);

    const studio = buildMockStudio(project, timeline, assets);

    // 1. 「すべて」スマートビン表示: スマートビン集計・色フィルタ・並び替え・使用回数・色ストリップ・メモ描画
    const allBinHtml = renderToStaticMarkup(
      createElement(MediaPool, {
        studio,
        initialSmartBin: "all",
        initialExpandedMetaAssetId: "asset_vid_4k",
      }),
    );
    expect(allBinHtml).toContain('data-testid="media-smart-bins"');
    expect(allBinHtml).toContain('data-testid="media-smart-bin-all"');
    expect(allBinHtml).toContain('data-testid="media-smart-bin-video"');
    expect(allBinHtml).toContain('data-testid="media-smart-bin-photo"');
    expect(allBinHtml).toContain('data-testid="media-smart-bin-audio"');
    expect(allBinHtml).toContain('data-testid="media-smart-bin-model3d"');
    expect(allBinHtml).toContain('data-testid="media-smart-bin-unused"');
    expect(allBinHtml).toContain('data-testid="media-smart-bin-missing"');
    expect(allBinHtml).toContain('data-testid="media-color-filter-bar"');
    expect(allBinHtml).toContain('data-testid="media-sort-resolution"');
    expect(allBinHtml).toContain('data-testid="media-sort-usage"');
    expect(allBinHtml).toContain('data-testid="media-color-strip-asset_vid_4k"');
    expect(allBinHtml).toContain('data-testid="media-meta-preview-asset_vid_4k"');
    expect(allBinHtml).toContain("冒頭ドローン空撮");
    expect(allBinHtml).toContain("#OP");
    expect(allBinHtml).toContain("使用中 ×2");
    expect(allBinHtml).toContain("未使用");
    expect(allBinHtml).toContain('data-testid="media-missing-badge-asset_missing_clip"');
    expect(allBinHtml).toContain('data-testid="media-meta-editor-asset_vid_4k"');
    expect(allBinHtml).toContain('data-testid="media-color-pick-asset_vid_4k-cyan"');

    // 2. 「動画」スマートビン＋シアン色フィルタ＋メモ検索へ切り替えて再描画しても保持されている
    const filteredHtml = renderToStaticMarkup(
      createElement(MediaPool, {
        studio,
        initialSmartBin: "video",
        initialColorFilter: "cyan",
        initialQuery: "ドローン",
      }),
    );
    expect(filteredHtml).toContain('data-testid="media-asset-row-asset_vid_4k"');
    expect(filteredHtml).toContain('data-testid="media-color-strip-asset_vid_4k"');
    expect(filteredHtml).toContain("冒頭ドローン空撮");
    expect(filteredHtml).not.toContain('data-testid="media-asset-row-asset_vid_hd"');
    expect(filteredHtml).not.toContain('data-testid="media-asset-row-asset_audio_bgm"');

    // 3. 「リンク切れ」スマートビン表示: リンク切れ素材のみ表示
    const missingBinHtml = renderToStaticMarkup(
      createElement(MediaPool, {
        studio,
        initialSmartBin: "missing",
      }),
    );
    expect(missingBinHtml).toContain('data-testid="media-asset-row-asset_missing_clip"');
    expect(missingBinHtml).not.toContain('data-testid="media-asset-row-asset_vid_4k"');

    // 4. 空状態の追加 CTA は直上の 5 種別案内と矛盾せず 1 行固定（whitespace-nowrap）で収まる (Issue #426)
    const emptyStudio = buildMockStudio(project, timeline, [], { density: "laptop" });
    const emptyHtml = renderToStaticMarkup(createElement(MediaPool, { studio: emptyStudio }));
    expect(emptyHtml).toContain("写真・動画・音声・PSD・3D");
    expect(emptyHtml).toContain('data-testid="media-pool-empty-add-button"');
    expect(emptyHtml).toContain("whitespace-nowrap");
    expect(emptyHtml).toContain("<span>メディアを追加</span>");
    expect(emptyHtml).not.toContain("メディアを追加（写真・動画・音声・PSD）");
  });
});
