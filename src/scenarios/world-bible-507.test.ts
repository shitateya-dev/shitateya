import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  handleStudioShortcutKeyDown,
  type ShortcutKeyboardEventLike,
} from "../app/useStudioShortcuts";
import type { StudioStateController, StudioWorkspaceMode } from "../app/useStudioState";
import {
  buildStyleBibleCitationsForSamples,
  detectDuplicateBibleEntryTitles,
  filterWorldBibleEntries,
  findBibleEntriesBySampleAssetId,
  getWorldBibleState,
  resolveEntryLinkedSamples,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
} from "../features/bible";
import {
  assetLibraryActions,
  buildMultiAssetStyleBible,
  createBrowserAssetLibraryClient,
  createSeedLibraryEntries,
  SharedAssetLibraryModal,
} from "../features/library";
import { TopBar } from "../features/topbar/TopBar";
import type {
  AssetLibraryEntryDto_Serialize,
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function createKeyEvent(overrides: Partial<ShortcutKeyboardEventLike>): ShortcutKeyboardEventLike {
  return {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: null,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...overrides,
  };
}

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
      version: "0.0.23",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "photo",
    activeStudioMode: overrides.activeStudioMode ?? "bible",
    density: overrides.density ?? "laptop",
    viewportWidth: overrides.viewportWidth ?? 1366,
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

function buildLibraryEntriesWithVideo(): AssetLibraryEntryDto_Serialize[] {
  const base = createSeedLibraryEntries();
  const videoSample: AssetLibraryEntryDto_Serialize = {
    id: "lib_motion_ref_05",
    title: "製品回転ライティング映像 (MP4)",
    kind: "video",
    originalFilename: "product_turntable_ref.mp4",
    storedRelPath: "entries/lib_motion_ref_05/product_turntable_ref.mp4",
    companionRelPaths: [],
    thumbnailRelPath: "entries/lib_motion_ref_05/thumb.png",
    thumbnailUri: null,
    fileSizeBytes: 12_400_000,
    geometry: null,
    recipe: {
      language: "prompt",
      script: undefined,
      prompt: "Slow 360 degree turntable lighting sweep over matte black hardware, 24fps",
      qualityNotes: "ハイライトがエッジを滑らかに走る速度（1周6秒）を基準とする。",
      styleSummary: "マット黒筐体のエッジ反射を確認するための6秒ターンテーブル映像見本。",
      tags: ["動画", "プロダクト", "ライティング", "CM品質"],
      rating: 5,
    },
    createdAtIso: "2026-12-20T09:00:00.000Z",
    updatedAtIso: "2026-12-22T09:00:00.000Z",
    usedInProjects: ["2026冬CM_本編"],
  };
  return [...base, videoSample];
}

afterEach(() => {
  worldBibleActions.resetAllForTests();
  assetLibraryActions.resetStore();
  vi.restoreAllMocks();
});

describe("種類別設定資料と不変ID見本双方向リンク 利用者シナリオ (Issue #507)", () => {
  it("シナリオ 1 (クローズ条件 1): 必要な種類の設定項目だけを登録し、絵・音・映像・3Dの見本を紐づけて説明と見本を一緒にたどれる（専用ワークスペース・Alt+6・Undo/Redo・永続化含む）", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const libraryEntries = buildLibraryEntriesWithVideo();
    const libClient = createBrowserAssetLibraryClient({ initialEntries: libraryEntries });
    assetLibraryActions.resetStore(libClient);
    await assetLibraryActions.loadEntries();

    const context: WorldBibleContext = {
      projectId: "proj_ad_winter_01",
      projectTitle: "2026冬プロダクトCM",
      seriesId: "series_brand_2026",
      seriesTitle: "2026冬ブランドキャンペーン",
      sharedScopeId: "scope_series_brand_2026",
    };

    // 初期は空から開始し、広告担当者が「商品」「ブランドの決まり」「場所」の必要項目だけ登録する
    worldBibleActions.syncContext(context, { seedIfEmpty: false });
    expect(getWorldBibleState().entries).toHaveLength(0);

    const productEntry = worldBibleActions.addEntry({
      kind: "product",
      title: "スマートスピーカー S1",
      disambiguationTag: "2026冬・マット黒",
      scope: "series",
      summary: "陽極酸化マット黒アルミ筐体。右端アンバーLEDと1.4mmパンチング穴を統一基準とする。",
      rules: ["筐体の金属粗さは 0.34 を維持し白飛びを防ぐ", "右端のLEDは暖色アンバーのみ使用"],
      details: "全カットでW180×H85×D72mmの実寸比率を守る。",
    });

    const brandEntry = worldBibleActions.addEntry({
      kind: "brand_rule",
      title: "ブランド正式表記とロゴ余白",
      scope: "series",
      summary: "製品名表記とロゴアイソレーション規定。",
      rules: ["ロゴ周囲は高さの 0.5 倍以上余白を確保する"],
    });

    // 絵(image)・音(audio)・映像(video)・3D(model3d) の見本を不変 assetId で紐づける
    const imgAsset = requireValue(
      libraryEntries.find((a) => a.id === "lib_neon_city_03"),
      "imgAsset",
    );
    const audioAsset = requireValue(
      libraryEntries.find((a) => a.id === "lib_cinematic_bgm_04"),
      "audioAsset",
    );
    const videoAsset = requireValue(
      libraryEntries.find((a) => a.id === "lib_motion_ref_05"),
      "videoAsset",
    );
    const modelAsset = requireValue(
      libraryEntries.find((a) => a.id === "lib_bt_speaker_01"),
      "modelAsset",
    );

    worldBibleActions.linkSample(productEntry.entryId, {
      asset: modelAsset,
      roleLabel: "製品3D正本",
      note: "筐体面取りとLED配置の基準",
    });
    worldBibleActions.linkSample(productEntry.entryId, {
      asset: imgAsset,
      roleLabel: "合成背景見本（絵）",
      note: "夜景合成時の輝度バランス",
    });
    worldBibleActions.linkSample(productEntry.entryId, {
      asset: audioAsset,
      roleLabel: "製品紹介トーン（音）",
      note: "96 BPM・ナレーション帯域ポケット基準",
    });
    worldBibleActions.linkSample(productEntry.entryId, {
      asset: videoAsset,
      roleLabel: "ライティング回転見本（映像）",
      note: "エッジハイライト速度の基準",
    });

    // 説明と見本4種すべてが1記事から同時に解決できることを確認
    const updatedProduct = requireValue(
      getWorldBibleState().entries.find((e) => e.entryId === productEntry.entryId),
      "updatedProduct",
    );
    const resolved = resolveEntryLinkedSamples(updatedProduct, libraryEntries);
    expect(resolved).toHaveLength(4);
    expect(resolved.every((r) => r.status === "resolved")).toBe(true);
    expect(resolved.map((r) => r.asset?.kind)).toEqual(["model3d", "image", "audio", "video"]);

    // 種別絞り込み: ブランドの決まりだけ表示しても商品だけ表示しても正しく絞れる
    const onlyBrand = filterWorldBibleEntries(getWorldBibleState().entries, {
      context,
      kindFilter: "brand_rule",
      libraryEntries,
    });
    expect(onlyBrand.map((e) => e.entryId)).toEqual([brandEntry.entryId]);

    // Undo / Redo で直前の見本紐づけを取り消し・再適用できる
    expect(worldBibleActions.undo()).toBe(true);
    expect(
      getWorldBibleState().entries.find((e) => e.entryId === productEntry.entryId)?.linkedSamples,
    ).toHaveLength(3);
    expect(worldBibleActions.redo()).toBe(true);
    expect(
      getWorldBibleState().entries.find((e) => e.entryId === productEntry.entryId)?.linkedSamples,
    ).toHaveLength(4);

    // 永続化ストレージから再読込しても説明・決まり・見本4件が完全復元される
    worldBibleActions.reloadFromStorage();
    const reloaded = getWorldBibleState().entries.find((e) => e.entryId === productEntry.entryId);
    expect(reloaded?.title).toBe("スマートスピーカー S1");
    expect(reloaded?.rules).toHaveLength(2);
    expect(reloaded?.linkedSamples).toHaveLength(4);

    // 専用「設定資料」ワークスペースおよびトップバータブ (Alt+6) の描画とショートカット検証
    const studioClient = createBrowserStudioClient();
    const project = await studioClient.createProject({
      name: "2026冬プロダクトCM",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await studioClient.getTimeline(project.id);
    const mockStudio = buildMockStudio(project, timeline, { activeStudioMode: "bible" });

    const selectedModes: StudioWorkspaceMode[] = [];
    const alt6Event = createKeyEvent({ altKey: true, code: "Digit6", key: "6" });
    expect(
      handleStudioShortcutKeyDown(alt6Event, mockStudio, {
        activeStudioMode: "photo",
        onSelectStudioMode: (mode) => selectedModes.push(mode),
      }),
    ).toBe(true);
    expect(selectedModes).toEqual(["bible"]);

    // 設定資料ワークスペース内では Photo/Timeline の単キー（v / b / Space）が誤爆しない
    const vEvent = createKeyEvent({ key: "v", code: "KeyV" });
    expect(handleStudioShortcutKeyDown(vEvent, mockStudio, { activeStudioMode: "bible" })).toBe(
      false,
    );

    const workspaceHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context,
        onOpenAssetLibrary: () => {},
      }),
    );
    expect(workspaceHtml).toContain('data-testid="world-bible-studio-workspace"');
    expect(workspaceHtml).toContain("スマートスピーカー S1");
    expect(workspaceHtml).toContain("製品3D正本");
    expect(workspaceHtml).toContain("合成背景見本（絵）");
    expect(workspaceHtml).toContain("製品紹介トーン（音）");
    expect(workspaceHtml).toContain("ライティング回転見本（映像）");

    const topBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio: mockStudio,
        activeStudioMode: "bible",
        onSelectStudioMode: () => {},
      }),
    );
    expect(topBarHtml).toContain('data-testid="workspace-tab-bible"');
    expect(topBarHtml).toContain("設定資料");

    const appHtml = renderToStaticMarkup(
      createElement(App, {
        client: studioClient,
        initialStudioMode: "bible",
      }),
    );
    expect(appHtml).toContain('data-testid="workspace-tab-bible"');
    expect(appHtml).toContain('data-testid="world-bible-studio-workspace"');
  });

  it("シナリオ 2 (クローズ条件 2): 同名の人物・商品を区別でき、設定側・見本側のどちらを改名しても参照先が維持され、見本からの逆引きと統一制作指示書への出典連携が機能する", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const libraryEntries = buildLibraryEntriesWithVideo();
    const libClient = createBrowserAssetLibraryClient({ initialEntries: libraryEntries });
    assetLibraryActions.resetStore(libClient);
    await assetLibraryActions.loadEntries();

    const context: WorldBibleContext = {
      projectId: "proj_short_ep1",
      projectTitle: "短編アニメ 第1話",
      seriesId: "series_aoi_story",
      seriesTitle: "蒼の記憶シリーズ",
      sharedScopeId: "scope_series_aoi",
    };
    worldBibleActions.syncContext(context, { seedIfEmpty: false });

    // 同名の人物「アオイ」を 2 件（現代編・回想編）登録し、別々の見本へ紐づける
    const aoiPresent = worldBibleActions.addEntry({
      kind: "character",
      title: "アオイ",
      disambiguationTag: "第1話 現代編",
      scope: "series",
      summary: "22歳。落ち着いた口調。紺色のトレンチコートを着用。",
      rules: ["現代編では常に左耳の銀イヤリングを描く"],
    });
    const aoiFlashback = worldBibleActions.addEntry({
      kind: "character",
      title: "アオイ",
      disambiguationTag: "3年前の回想編",
      scope: "project",
      summary: "19歳。少し早口。白シャツに青いカーディガン。",
      rules: ["回想編では銀イヤリングは付けない"],
    });

    expect(aoiPresent.entryId).not.toBe(aoiFlashback.entryId);

    const bgAsset = requireValue(
      libraryEntries.find((a) => a.id === "lib_neon_city_03"),
      "bgAsset",
    );
    const lampAsset = requireValue(
      libraryEntries.find((a) => a.id === "lib_desk_lamp_02"),
      "lampAsset",
    );
    const speakerAsset = requireValue(
      libraryEntries.find((a) => a.id === "lib_bt_speaker_01"),
      "speakerAsset",
    );

    worldBibleActions.linkSample(aoiPresent.entryId, {
      asset: bgAsset,
      roleLabel: "現代編メイン雰囲気見本",
      note: "寒色ティール寄りの肌・服色調整",
    });
    worldBibleActions.linkSample(aoiPresent.entryId, {
      asset: speakerAsset,
      roleLabel: "現代編携行ガジェット見本",
      note: "マット黒トーン合わせ",
    });
    worldBibleActions.linkSample(aoiFlashback.entryId, {
      asset: lampAsset,
      roleLabel: "回想編暖色ライティング見本",
      note: "3000K 暖色逆光で現代編と差別化",
    });

    // 同名検出が機能し、両方とも区別タグ付きで判別できる
    const duplicates = detectDuplicateBibleEntryTitles(getWorldBibleState().entries);
    expect(duplicates.has("アオイ")).toBe(true);

    // 1. 片方（「アオイ」現代編）の設定名称を「蒼井 凛（現代）」へ改名しても、entryId と見本参照先が変わらず、
    //    もう一方の「アオイ（回想編）」へ誤って移らない
    worldBibleActions.updateEntry(aoiPresent.entryId, { title: "蒼井 凛（現代）" });
    const afterEntryRename = getWorldBibleState().entries;
    const renamedPresent = requireValue(
      afterEntryRename.find((e) => e.entryId === aoiPresent.entryId),
      "renamedPresent",
    );
    const untouchedFlashback = requireValue(
      afterEntryRename.find((e) => e.entryId === aoiFlashback.entryId),
      "untouchedFlashback",
    );

    expect(renamedPresent.title).toBe("蒼井 凛（現代）");
    expect(renamedPresent.linkedSamples.map((r) => r.assetId)).toEqual([
      "lib_neon_city_03",
      "lib_bt_speaker_01",
    ]);
    expect(untouchedFlashback.title).toBe("アオイ");
    expect(untouchedFlashback.linkedSamples.map((r) => r.assetId)).toEqual(["lib_desk_lamp_02"]);

    // 2. 見本素材側（lib_neon_city_03）を共有ライブラリーで改名しても、assetId 一致でリンクが切れず追従する
    const renamedLibAsset = await assetLibraryActions.updateEntry({
      entryId: "lib_neon_city_03",
      title: "ネオン路地裏_確定版v2 (PNG)",
    });
    expect(renamedLibAsset?.title).toBe("ネオン路地裏_確定版v2 (PNG)");

    const liveLibraryEntries = (await libClient.listEntries(null)) ?? [];
    const resolvedAfterAssetRename = resolveEntryLinkedSamples(renamedPresent, liveLibraryEntries);
    const bgResolved = requireValue(
      resolvedAfterAssetRename.find((r) => r.ref.assetId === "lib_neon_city_03"),
      "bgResolved",
    );
    expect(bgResolved.status).toBe("resolved");
    expect(bgResolved.asset?.title).toBe("ネオン路地裏_確定版v2 (PNG)");
    expect(bgResolved.renamedSinceLink).toBe(true);

    // 3. 見本（assetId）から関連する設定記事を逆引きできる
    const reverseForBg = findBibleEntriesBySampleAssetId(
      getWorldBibleState().entries,
      "lib_neon_city_03",
      context,
    );
    expect(reverseForBg.map((e) => e.entryId)).toEqual([aoiPresent.entryId]);
    expect(reverseForBg[0].title).toBe("蒼井 凛（現代）");

    const reverseForLamp = findBibleEntriesBySampleAssetId(
      getWorldBibleState().entries,
      "lib_desk_lamp_02",
      context,
    );
    expect(reverseForLamp.map((e) => e.entryId)).toEqual([aoiFlashback.entryId]);

    // 4. 統一制作指示書（スタイルバイブル）に、参照見本に紐づく設定資料の出典・決まりごとが記載される
    const pickedAssets = liveLibraryEntries.filter((a) =>
      ["lib_neon_city_03", "lib_bt_speaker_01"].includes(a.id),
    );
    const citations = buildStyleBibleCitationsForSamples(
      getWorldBibleState().entries,
      pickedAssets.map((a) => a.id),
      context,
    );
    expect(citations).toHaveLength(1);
    expect(citations[0].entryId).toBe(aoiPresent.entryId);
    expect(citations[0].rules).toContain("現代編では常に左耳の銀イヤリングを描く");

    const styleBibleStandard = buildMultiAssetStyleBible(pickedAssets, {
      targetTheme: "第1話 クライマックスの立ち絵と背景",
      format: "standard",
      worldBibleCitations: citations,
    });
    expect(styleBibleStandard.citations).toHaveLength(1);
    expect(styleBibleStandard.markdown).toContain("根拠となる設定資料（出典・守るべき決まり）");
    expect(styleBibleStandard.markdown).toContain(aoiPresent.entryId);
    expect(styleBibleStandard.markdown).toContain("蒼井 凛（現代）");
    expect(styleBibleStandard.markdown).toContain("現代編では常に左耳の銀イヤリングを描く");

    const styleBibleCompact = buildMultiAssetStyleBible(pickedAssets, {
      targetTheme: "第1話 クライマックスの立ち絵と背景",
      format: "compact",
      worldBibleCitations: citations,
    });
    expect(styleBibleCompact.markdown).toContain(aoiPresent.entryId);
    expect(styleBibleCompact.markdown).toContain("現代編では常に左耳の銀イヤリングを描く");

    // 5. SharedAssetLibraryModal の詳細画面（逆引き）とスタイルバイブル画面（出典表示）の SSR 描画検証
    const studioClient = createBrowserStudioClient();
    const project = await studioClient.createProject({
      name: "短編アニメ 第1話",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const projectWithSeries: ProjectSnapshotDto_Serialize = {
      ...project,
      id: context.projectId ?? project.id,
      productionContext: {
        productionUid: "prod_aoi_ep01",
        seriesId: context.seriesId ?? "series_aoi_story",
        seriesTitle: context.seriesTitle ?? "蒼の記憶シリーズ",
        sharedScopeId: context.sharedScopeId ?? "scope_series_aoi",
        episodeId: "ep_01",
        episodeNumber: 1,
        episodeOrder: 1,
        episodeTitle: "第1話",
        deliverableKind: "main",
      },
    };
    const timeline = await studioClient.getTimeline(project.id);
    const mockStudio = buildMockStudio(projectWithSeries, timeline);

    assetLibraryActions.selectEntry("lib_neon_city_03");
    const detailModalHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio: mockStudio,
        onClose: () => {},
        onOpenBibleEntry: () => {},
      }),
    );
    expect(detailModalHtml).toContain('data-testid="asset-library-linked-bible-entries"');
    expect(detailModalHtml).toContain(
      `data-testid="asset-library-jump-bible-${aoiPresent.entryId}"`,
    );
    expect(detailModalHtml).toContain("蒼井 凛（現代）");

    assetLibraryActions.setPickedEntries(["lib_neon_city_03", "lib_bt_speaker_01"]);
    assetLibraryActions.openStyleBibleMode();
    const bibleModalHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio: mockStudio,
        onClose: () => {},
        onOpenBibleEntry: () => {},
      }),
    );
    expect(bibleModalHtml).toContain('data-testid="asset-library-bible-world-citations"');
    expect(bibleModalHtml).toContain(
      `data-testid="asset-library-bible-cite-${aoiPresent.entryId}"`,
    );
    expect(bibleModalHtml).toContain("現代編では常に左耳の銀イヤリングを描く");
  });

  it("シナリオ 3 (クローズ条件 3 + スコープ厳格分離): 見本が削除されても説明と元の対応が残り、同名の別素材を後から登録しても勝手には置き換わらない。また別シリーズ・単発案件の設定が混ざらない", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    const libraryEntries = buildLibraryEntriesWithVideo();
    const libClient = createBrowserAssetLibraryClient({ initialEntries: libraryEntries });
    assetLibraryActions.resetStore(libClient);
    await assetLibraryActions.loadEntries();

    const seriesAContext: WorldBibleContext = {
      projectId: "proj_series_a_ep1",
      projectTitle: "シリーズA 第1話",
      seriesId: "series_a",
      seriesTitle: "飲料ブランドA 2026",
      sharedScopeId: "scope_series_a",
    };
    const seriesBContext: WorldBibleContext = {
      projectId: "proj_series_b_ep1",
      projectTitle: "シリーズB 第1話",
      seriesId: "series_b",
      seriesTitle: "別クライアントB",
      sharedScopeId: "scope_series_b",
    };
    const standaloneContext: WorldBibleContext = {
      projectId: "proj_standalone_spot",
      projectTitle: "単発スポット広告",
      seriesId: null,
      seriesTitle: null,
    };
    const seriesASharingOffContext: WorldBibleContext = {
      projectId: "proj_series_a_ep1",
      projectTitle: "シリーズA 第1話",
      seriesId: "series_a",
      seriesTitle: "飲料ブランドA 2026",
      sharedScopeId: null,
    };

    worldBibleActions.syncContext(seriesAContext, { seedIfEmpty: false });

    const bottleEntry = worldBibleActions.addEntry({
      kind: "product",
      title: "限定ボトル",
      disambiguationTag: "2026春・シトラス",
      scope: "series",
      summary: "ラベル正面の金色箔押しと緑ガラスの透過感を厳守する。",
      rules: ["ボトル肩部のエンボス文字を潰さない"],
      details: "撮影・CGの両方で同一ラベル比率を用いる。",
    });

    const ep1OnlyEntry = worldBibleActions.addEntry({
      kind: "costume",
      title: "第1話限定・春色コート",
      scope: "project",
      summary: "第1話のみ使用する衣装設定。",
    });

    const originalAsset = requireValue(
      libraryEntries.find((a) => a.id === "lib_bt_speaker_01"),
      "originalAsset",
    );
    worldBibleActions.linkSample(bottleEntry.entryId, {
      asset: originalAsset,
      roleLabel: "限定ボトル正本3D",
      note: "ラベル比率とガラス粗さの根拠",
    });

    // 1. 共有ライブラリーから紐づけ済み見本 (lib_bt_speaker_01) を削除する
    const deleted = await assetLibraryActions.deleteEntry("lib_bt_speaker_01");
    expect(deleted).toBe(true);

    // 2. 削除前と全く同じタイトルを持つ「別の新しい素材」（異なる assetId）を共有ライブラリーへ登録する
    const imposterAsset = requireValue(
      await assetLibraryActions.saveEntry({
        sourcePath: "/assets/new_duplicate_title.glb",
        title: originalAsset.title, // 完全同名の別素材！
        kind: "model3d",
        tags: ["3Dモデル", "別試作"],
        styleSummary: "別担当が作った同名ファイル",
        qualityNotes: "未承認試作",
        rating: 3,
      }),
      "imposterAsset",
    );
    expect(imposterAsset.title).toBe(originalAsset.title);
    expect(imposterAsset.id).not.toBe(originalAsset.id);

    // 3. 設定記事の説明・決まりごと・元の対応がそのまま残り、同名別素材へ勝手に置き換わっていないことを検証
    const currentEntries = getWorldBibleState().entries;
    const preservedBottle = requireValue(
      currentEntries.find((e) => e.entryId === bottleEntry.entryId),
      "preservedBottle",
    );
    expect(preservedBottle.summary).toContain("金色箔押し");
    expect(preservedBottle.rules).toEqual(["ボトル肩部のエンボス文字を潰さない"]);
    expect(preservedBottle.linkedSamples).toHaveLength(1);
    expect(preservedBottle.linkedSamples[0].assetId).toBe("lib_bt_speaker_01");
    expect(preservedBottle.linkedSamples[0].capturedTitle).toBe(originalAsset.title);
    expect(preservedBottle.linkedSamples[0].roleLabel).toBe("限定ボトル正本3D");

    const latestLibraryEntries = await libClient.listEntries(null);
    const resolvedAfterMissing = resolveEntryLinkedSamples(preservedBottle, latestLibraryEntries);
    expect(resolvedAfterMissing).toHaveLength(1);
    expect(resolvedAfterMissing[0].status).toBe("missing");
    expect(resolvedAfterMissing[0].asset).toBeNull();
    // 同名別素材は候補情報として安全表示されるだけで、自動置換は絶対に起きない
    expect(resolvedAfterMissing[0].sameTitleDifferentIdCandidates.map((c) => c.id)).toEqual([
      imposterAsset.id,
    ]);

    // 画面にも「見本が見つかりません（元の対応を保持）」と「自動では置き換えていません」が表示される
    const missingHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: seriesAContext,
        onOpenAssetLibrary: () => {},
      }),
    );
    expect(missingHtml).toContain('data-testid="world-bible-sample-missing-lib_bt_speaker_01"');
    expect(missingHtml).toContain(
      'data-testid="world-bible-no-auto-replace-notice-lib_bt_speaker_01"',
    );
    expect(missingHtml).toContain("見本が見つかりません（元の対応を保持）");
    expect(missingHtml).toContain("自動では置き換えていません");

    // 4. 明示的に「別の見本へ付け替える」操作をしたときだけ、新しい assetId へ更新される
    worldBibleActions.rebindSample(bottleEntry.entryId, "lib_bt_speaker_01", imposterAsset);
    const afterRebind = requireValue(
      getWorldBibleState().entries.find((e) => e.entryId === bottleEntry.entryId),
      "afterRebind",
    );
    expect(afterRebind.linkedSamples[0].assetId).toBe(imposterAsset.id);
    expect(afterRebind.linkedSamples[0].roleLabel).toBe("限定ボトル正本3D");
    const resolvedAfterRebind = resolveEntryLinkedSamples(afterRebind, latestLibraryEntries);
    expect(resolvedAfterRebind[0].status).toBe("resolved");
    expect(resolvedAfterRebind[0].asset?.id).toBe(imposterAsset.id);

    // 5. スコープ厳格分離: シリーズAの設定がシリーズB・単発案件・共有オフ状態へ一切混入しない
    const visibleInSeriesA = filterWorldBibleEntries(getWorldBibleState().entries, {
      context: seriesAContext,
    });
    expect(visibleInSeriesA.map((e) => e.entryId)).toEqual(
      expect.arrayContaining([bottleEntry.entryId, ep1OnlyEntry.entryId]),
    );
    expect(visibleInSeriesA).toHaveLength(2);

    const visibleInSeriesB = filterWorldBibleEntries(getWorldBibleState().entries, {
      context: seriesBContext,
    });
    expect(visibleInSeriesB).toHaveLength(0);

    const visibleInStandalone = filterWorldBibleEntries(getWorldBibleState().entries, {
      context: standaloneContext,
    });
    expect(visibleInStandalone).toHaveLength(0);

    // シリーズ共有が明示オフの場合は、この作品だけの設定は見えるがシリーズ共通設定は混ざらない
    const visibleWhenSharingOff = filterWorldBibleEntries(getWorldBibleState().entries, {
      context: seriesASharingOffContext,
    });
    expect(visibleWhenSharingOff.map((e) => e.entryId)).toEqual([ep1OnlyEntry.entryId]);
  });
});
