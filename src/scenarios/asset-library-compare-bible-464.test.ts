import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  assetLibraryActions,
  buildAssetComparisonReport,
  buildMultiAssetStyleBible,
  createBrowserAssetLibraryClient,
  createSeedLibraryEntries,
  extractTopLibraryTags,
  filterLibraryEntries,
  getAssetLibraryState,
  SharedAssetLibraryModal,
} from "../features/library";
import type {
  AssetLibraryEntryDto_Serialize,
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
      version: "0.0.21",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "photo",
    activeStudioMode: overrides.activeStudioMode ?? "scene3d",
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

function buildExtendedLibraryEntries(): AssetLibraryEntryDto_Serialize[] {
  const base = createSeedLibraryEntries();
  const draftModelLowRated: AssetLibraryEntryDto_Serialize = {
    id: "lib_draft_mug_05",
    title: "試作セラミックマグ (GLB)",
    kind: "model3d",
    originalFilename: "draft_ceramic_mug.glb",
    storedRelPath: "entries/lib_draft_mug_05/draft_ceramic_mug.glb",
    companionRelPaths: [],
    thumbnailRelPath: "entries/lib_draft_mug_05/thumb.png",
    thumbnailUri: null,
    fileSizeBytes: 620_000,
    geometry: {
      format: "glb",
      vertexCount: 1820,
      triangleCount: 2940,
      materialCount: 1,
      boundsSize: [0.11, 0.095, 0.085],
      hasTextures: false,
    },
    recipe: {
      language: "prompt",
      script: undefined,
      prompt: "試作段階のマット白セラミックマグカップ",
      qualityNotes: "取っ手付け根の分割が粗いため本番利用不可。シルエット検証用。",
      styleSummary: "ミニマル白陶器マグ（ラフ検証用）",
      tags: ["3Dモデル", "インテリア", "試作"],
      rating: 3,
    },
    createdAtIso: "2026-12-10T09:00:00.000Z",
    updatedAtIso: "2026-12-17T10:00:00.000Z",
    usedInProjects: [],
  };
  const coffeeDrippperApproved: AssetLibraryEntryDto_Serialize = {
    id: "lib_coffee_dripper_06",
    title: "真鍮フレーム・コーヒードリッパー (GLB)",
    kind: "model3d",
    originalFilename: "brass_coffee_dripper.glb",
    storedRelPath: "entries/lib_coffee_dripper_06/brass_coffee_dripper.glb",
    companionRelPaths: [],
    thumbnailRelPath: "entries/lib_coffee_dripper_06/thumb.png",
    thumbnailUri: null,
    fileSizeBytes: 1_540_000,
    geometry: {
      format: "glb",
      vertexCount: 7340,
      triangleCount: 11200,
      materialCount: 3,
      boundsSize: [0.14, 0.21, 0.14],
      hasTextures: true,
    },
    recipe: {
      language: "python",
      script: [
        "import trimesh",
        "scene = trimesh.Scene()",
        "stand = trimesh.creation.cylinder(radius=0.068, height=0.012, sections=48)",
        "stand.visual.material = trimesh.visual.material.PBRMaterial(metallicFactor=0.88, roughnessFactor=0.26)",
        'scene.add_geometry(stand, node_name="brass_stand")',
        'scene.export("brass_coffee_dripper.glb")',
      ].join("\n"),
      prompt: "マット黒ベースとヘアライン真鍮フレーム、耐熱クリアガラスサーバーのドリッパー",
      qualityNotes:
        "真鍮フレームは金属度 0.88・粗さ 0.26、ガラス厚み 2.2mm と面取り分割数 4 以上を維持。",
      styleSummary:
        "プロダクトCM向けミニマル工業デザイン×真鍮アクセント。カフェ・書斎シリーズ統一仕様。",
      tags: ["3Dモデル", "プロダクト", "真鍮", "ガラス", "CM品質"],
      rating: 4,
    },
    createdAtIso: "2026-12-19T12:00:00.000Z",
    updatedAtIso: "2026-12-22T08:00:00.000Z",
    usedInProjects: ["書斎モーショングラフィックス", "春の新製品サムネイル"],
  };
  return [...base, draftModelLowRated, coffeeDrippperApproved];
}

afterEach(() => {
  assetLibraryActions.resetStore();
});

describe("共有素材ライブラリー スマート絞り込み・2件並べて比較・統一スタイルバイブルシナリオ (Issue #464)", () => {
  it("シナリオ 1: 複数素材から ★4以上・スクリプト付き・複数タグチップで高品質なお手本 3D モデルを瞬時に絞り込める", async () => {
    const entries = buildExtendedLibraryEntries();
    const topTags = extractTopLibraryTags(entries, 12);
    expect(topTags[0]).toEqual({ tag: "3Dモデル", count: 4 });
    expect(topTags.some((t) => t.tag === "CM品質" && t.count === 2)).toBe(true);

    // ★4以上 + スクリプト付き → 試作マグ(★3・スクリプトなし)・画像(スクリプトなし)・BGM(スクリプトなし)が除外される
    const highQualityScripted = filterLibraryEntries(entries, {
      minRating: 4,
      onlyWithScript: true,
      sortBy: "rating_desc",
    });
    expect(highQualityScripted.map((e) => e.id)).toEqual([
      "lib_bt_speaker_01",
      "lib_desk_lamp_02",
      "lib_coffee_dripper_06",
    ]);

    // さらに複数タグチップ「3Dモデル」「CM品質」でAND絞り込み
    const cmModels = filterLibraryEntries(entries, {
      minRating: 4,
      onlyWithScript: true,
      selectedTags: ["3Dモデル", "CM品質"],
      sortBy: "rating_desc",
    });
    expect(cmModels.map((e) => e.id)).toEqual(["lib_bt_speaker_01", "lib_coffee_dripper_06"]);

    // ストアのクイックフィルタ状態切替と条件クリアが正しく連動する
    const libraryClient = createBrowserAssetLibraryClient({ initialEntries: entries });
    assetLibraryActions.resetStore(libraryClient);
    await assetLibraryActions.loadEntries();

    assetLibraryActions.setMinRating(4);
    assetLibraryActions.setOnlyWithScript(true);
    assetLibraryActions.toggleTagFilter("3Dモデル");
    assetLibraryActions.toggleTagFilter("CM品質");

    const state = getAssetLibraryState();
    expect(state.minRating).toBe(4);
    expect(state.onlyWithScript).toBe(true);
    expect(state.selectedTags).toEqual(["3Dモデル", "CM品質"]);

    const storeFiltered = filterLibraryEntries(state.entries, {
      text: state.searchText,
      kind: state.kindFilter,
      minRating: state.minRating,
      onlyWithScript: state.onlyWithScript,
      selectedTags: state.selectedTags,
      sortBy: state.sortBy,
    });
    expect(storeFiltered.map((e) => e.id)).toEqual(["lib_coffee_dripper_06", "lib_bt_speaker_01"]);

    assetLibraryActions.clearFilters();
    expect(getAssetLibraryState().onlyWithScript).toBe(false);
    expect(getAssetLibraryState().selectedTags).toEqual([]);
    expect(getAssetLibraryState().minRating).toBe(0);
  });

  it("シナリオ 2: 2 つの候補素材を選択して比較モードを開き、評価差・共通タグ/差分タグ・品質メモ・スクリプト概要を比較して片方を採用配置できる", async () => {
    const entries = buildExtendedLibraryEntries();
    const speaker = entries.find((e) => e.id === "lib_bt_speaker_01");
    const dripper = entries.find((e) => e.id === "lib_coffee_dripper_06");
    expect(speaker).toBeDefined();
    expect(dripper).toBeDefined();
    if (!speaker || !dripper) return;

    // 1. 純粋比較モデルで評価差・共通タグ・固有タグ・スクリプト行数差・共通点/相違点を検証
    const report = buildAssetComparisonReport(speaker, dripper);
    expect(report.ratingDiff).toBe(1);
    expect(report.ratingVerdictJa).toContain("+1");
    expect(report.sameKind).toBe(true);
    expect(report.commonTags).toEqual(["3Dモデル", "プロダクト", "CM品質"]);
    expect(report.leftOnlyTags).toEqual(["ガジェット", "金属質感"]);
    expect(report.rightOnlyTags).toEqual(["真鍮", "ガラス"]);
    expect(report.left.hasScript).toBe(true);
    expect(report.right.hasScript).toBe(true);
    expect(report.scriptLineDiff).toBeGreaterThan(0);
    expect(report.left.qualityNotes).toContain("金属粗さ 0.34");
    expect(report.right.qualityNotes).toContain("金属度 0.88");
    expect(report.commonalities.some((c) => c.includes("共通タグ"))).toBe(true);
    expect(report.differences.some((d) => d.includes("スクリプト規模差"))).toBe(true);

    // 2. ストアで2件選択→比較モードを開き、UIに両候補・比較要点・採用配置ボタンが描画されること
    const studioClient = createBrowserStudioClient();
    const project = await studioClient.createProject({
      name: "カフェCMシリーズ_Vol2",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await studioClient.getTimeline(project.id);

    const libraryClient = createBrowserAssetLibraryClient({ initialEntries: entries });
    assetLibraryActions.resetStore(libraryClient);
    await assetLibraryActions.loadEntries();

    assetLibraryActions.togglePickedEntry(speaker.id);
    assetLibraryActions.togglePickedEntry(dripper.id);
    assetLibraryActions.openCompareMode();

    expect(getAssetLibraryState().pickedEntryIds).toEqual([speaker.id, dripper.id]);
    expect(getAssetLibraryState().inspectorMode).toBe("compare");

    const studio = buildMockStudio(project, timeline);
    const compareHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio,
        onClose: () => {},
      }),
    );
    expect(compareHtml).toContain('data-testid="asset-library-selection-bar"');
    expect(compareHtml).toContain("2 件選択中");
    expect(compareHtml).toContain('data-testid="asset-library-compare-view"');
    expect(compareHtml).toContain('data-testid="asset-library-compare-left"');
    expect(compareHtml).toContain('data-testid="asset-library-compare-right"');
    expect(compareHtml).toContain("精密Bluetoothスピーカー (GLB)");
    expect(compareHtml).toContain("真鍮フレーム・コーヒードリッパー (GLB)");
    expect(compareHtml).toContain('data-testid="asset-library-compare-common-tag-CM品質"');
    expect(compareHtml).toContain('data-testid="asset-library-compare-import-right"');
    expect(compareHtml).toContain("こちらをタイムライン／写真へ配置");

    // 3. 比較した右候補（真鍮ドリッパー）を現在の作品へ採用配置して使用履歴とメディアプールへ反映
    const imported = await assetLibraryActions.importEntryToProject({
      projectId: project.id,
      projectName: project.name,
      entryId: dripper.id,
    });
    expect(imported).not.toBeNull();
    expect(imported?.entry.usedInProjects).toContain("カフェCMシリーズ_Vol2");

    const addedMedia = await studioClient.addMediaAssets({
      projectId: project.id,
      paths: [imported?.importedPath ?? ""],
    });
    expect(addedMedia.project.mediaPool).toHaveLength(1);
    expect(addedMedia.project.mediaPool[0].name).toBe("brass_coffee_dripper.glb");
  });

  it("シナリオ 3: 3 つの採用済みお手本素材を選び、新規テーマを入力して統一制作指示書（スタイルバイブル）を生成・コピーでき、全お手本素材の情報が欠落なく含まれる", async () => {
    const entries = buildExtendedLibraryEntries();
    const refs = [
      entries.find((e) => e.id === "lib_bt_speaker_01"),
      entries.find((e) => e.id === "lib_desk_lamp_02"),
      entries.find((e) => e.id === "lib_coffee_dripper_06"),
    ].filter((e): e is AssetLibraryEntryDto_Serialize => Boolean(e));
    expect(refs).toHaveLength(3);

    const targetTheme = "同じテイストのコーヒーミル 3D モデル";

    // 1. 標準形式（日本語＋英語キーワード併記）の生成検証
    const standardBible = buildMultiAssetStyleBible(refs, {
      targetTheme,
      format: "standard",
    });
    expect(standardBible.referenceCount).toBe(3);
    expect(standardBible.commonTags).toEqual(["3Dモデル"]);
    expect(standardBible.scriptLanguages).toContain("python");
    expect(standardBible.fileExtensions).toContain(".glb");
    expect(standardBible.fileExtensions).toContain(".gltf");
    expect(standardBible.englishKeywords.length).toBeGreaterThan(0);

    expect(standardBible.markdown).toContain(targetTheme);
    expect(standardBible.markdown).toContain("English Style Keywords");
    expect(standardBible.markdown).toContain("スケール感と造形比率");
    expect(standardBible.markdown).toContain("質感・マテリアル・色温度");
    for (const ref of refs) {
      expect(standardBible.markdown).toContain(ref.title);
      expect(standardBible.markdown).toContain(ref.recipe.styleSummary);
      expect(standardBible.markdown).toContain(ref.recipe.qualityNotes);
    }
    expect(standardBible.markdown).toContain("```python");
    expect(standardBible.markdown).toContain(".glb");
    expect(standardBible.markdown).toContain(".gltf");

    // 2. コンパクト版の生成検証（短くまとまりつつ全お手本の核となる情報が欠落しない）
    const compactBible = buildMultiAssetStyleBible(refs, {
      targetTheme,
      format: "compact",
    });
    expect(compactBible.markdown.length).toBeLessThan(standardBible.markdown.length);
    expect(compactBible.markdown).toContain(targetTheme);
    for (const ref of refs) {
      expect(compactBible.markdown).toContain(ref.title);
      expect(compactBible.markdown).toContain(ref.recipe.styleSummary);
      expect(compactBible.markdown).toContain(ref.recipe.qualityNotes);
    }
    expect(compactBible.markdown).toContain("```python");

    // 3. ストア経由で 3 件選択 → 統一スタイルバイブル画面を開き、入力テーマ・お手本帯・プレビュー・コピーボタンを検証
    const studioClient = createBrowserStudioClient();
    const project = await studioClient.createProject({
      name: "カフェCMシリーズ_Vol2",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await studioClient.getTimeline(project.id);

    const libraryClient = createBrowserAssetLibraryClient({ initialEntries: entries });
    assetLibraryActions.resetStore(libraryClient);
    await assetLibraryActions.loadEntries();

    for (const ref of refs) {
      assetLibraryActions.togglePickedEntry(ref.id);
    }
    assetLibraryActions.setStyleBibleTargetTheme(targetTheme);
    assetLibraryActions.openStyleBibleMode();

    const bibleHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio: buildMockStudio(project, timeline),
        onClose: () => {},
      }),
    );
    expect(bibleHtml).toContain('data-testid="asset-library-style-bible-view"');
    expect(bibleHtml).toContain('data-testid="asset-library-bible-references"');
    expect(bibleHtml).toContain('data-testid="asset-library-bible-theme-input"');
    expect(bibleHtml).toContain('data-testid="asset-library-bible-preview"');
    expect(bibleHtml).toContain('data-testid="asset-library-copy-bible-btn"');
    expect(bibleHtml).toContain("統一レシピをコピー");
    expect(bibleHtml).toContain(targetTheme);
    for (const ref of refs) {
      expect(bibleHtml).toContain(ref.title);
    }
  });
});
