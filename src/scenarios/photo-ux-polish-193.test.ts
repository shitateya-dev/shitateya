import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  PHOTO_INSPECTOR_CATEGORIES,
  PhotoInspector,
  type PhotoInspectorExtendedSectionId,
  resolvePhotoInspectorCategory,
} from "../features/inspector/PhotoInspector";
import {
  createDefaultHslMixerState,
  createDefaultLevelsState,
  updateHslBand,
} from "../features/inspector/PhotoLevelsHslPanel";
import { formatPhotoOptionBarToolTitle, PhotoOptionBar } from "../features/photo/PhotoOptionBar";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import {
  type ExtendedPhotoToolId,
  getPhotoProState,
  photoProActions,
  resolveProjectHslMixer,
  resolveProjectLevels,
} from "../features/photo/photoProStore";
import { photoSafeZoneActions } from "../features/photo/photoSafeZoneStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

function installMockLocalStorage(): Storage {
  const store = new Map<string, string>();
  const mock: Storage = {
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
  Object.defineProperty(globalThis, "localStorage", {
    value: mock,
    configurable: true,
    writable: true,
  });
  return mock;
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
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
    timeline: null,
    workspace: "photo",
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
    mediaAssets: [],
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

function countVisibleSections(html: string): number {
  return (html.match(/data-inspector-section-visible="true"/g) ?? []).length;
}

function assertSectionVisibility(html: string, testId: string, expectedVisible: boolean): void {
  const pattern = new RegExp(
    `data-testid="${testId}"[^>]*data-inspector-section-visible="(true|false)"`,
  );
  const match = html.match(pattern);
  expect(match, `section ${testId} should render visibility attribute`).not.toBeNull();
  expect(match?.[1]).toBe(expectedVisible ? "true" : "false");
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  photoSafeZoneActions.resetPhotoSafeZoneState({ clearStorage: true });
});

describe("Issue #193: Photo 画面のインスペクタ埋没・重複整理・全ツールオプション表示・レベル/HSL 永続化シナリオ", () => {
  it("シナリオ 1: 1280×720 ノートPC画面で PhotoInspector が 4 カテゴリに整理され、どの調整項目を選んでも閉じた見出しに埋もれず単一セクションが最上部へ表示される", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Laptop_1280x720_Inspector_Nav",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "サムネイル写真",
      kind: "image",
      sourcePath: "/samples/thumb.jpg",
    });
    const studio = buildMockStudioController(project);

    // 初期表示：4 カテゴリタブが並び、基本色調セクションのみ可視（他 10 セクションは hidden で埋没ゼロ）
    const initialHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    expect(initialHtml).toContain('data-testid="photo-inspector-category-tabs"');
    for (const cat of PHOTO_INSPECTOR_CATEGORIES) {
      expect(initialHtml).toContain(`data-inspector-category="${cat.id}"`);
      expect(initialHtml).toContain(cat.label);
    }
    expect(initialHtml).toContain('data-active-category="color"');
    expect(initialHtml).toContain('data-active-section="grade"');
    expect(countVisibleSections(initialHtml)).toBe(1);
    assertSectionVisibility(initialHtml, "photo-inspector-grade-section", true);
    assertSectionVisibility(initialHtml, "photo-inspector-filters-section", false);
    assertSectionVisibility(initialHtml, "photo-inspector-levels-hsl-section", false);
    assertSectionVisibility(initialHtml, "photo-inspector-scopes-section", false);

    // 以前は画面下へ埋もれていた全下段セクションを含む 11 項目すべてで、選択時に該当 1 セクションのみ最上部可視になる
    const sectionTestIdMap: Record<PhotoInspectorExtendedSectionId, string> = {
      grade: "photo-inspector-grade-section",
      lut: "photo-inspector-lut-section",
      colorMatch: "photo-inspector-color-match-section",
      curve: "photo-inspector-curve-section",
      wheels: "photo-inspector-wheels-section",
      levelsHsl: "photo-inspector-levels-hsl-section",
      layerStyles: "photo-inspector-layer-styles-section",
      magicWand: "photo-inspector-magic-wand-section",
      liquify: "photo-inspector-liquify-section",
      filters: "photo-inspector-filters-section",
      transform: "photo-inspector-transform-section",
      cropStraighten: "photo-inspector-crop-straighten-section",
      lensPerspective: "photo-inspector-lens-perspective-section",
      scopes: "photo-inspector-scopes-section",
    };

    for (const [sectionId, sectionTestId] of Object.entries(sectionTestIdMap) as Array<
      [PhotoInspectorExtendedSectionId, string]
    >) {
      const switchedHtml = renderToStaticMarkup(
        createElement(PhotoInspector, { studio, initialOpenSection: sectionId }),
      );
      const expectedCategory = resolvePhotoInspectorCategory(sectionId);
      expect(switchedHtml).toContain(`data-active-category="${expectedCategory}"`);
      expect(switchedHtml).toContain(`data-active-section="${sectionId}"`);
      expect(countVisibleSections(switchedHtml)).toBe(1);
      assertSectionVisibility(switchedHtml, sectionTestId, true);
    }

    // 全展開モードでは 14 セクションすべてが可視・展開される
    const allOpenHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "all" }),
    );
    expect(allOpenHtml).toContain('data-all-sections-open="true"');
    expect(countVisibleSections(allOpenHtml)).toBe(14);
  });

  it("シナリオ 2: 重複していた「クロップ」セクションと上部バーの「安全枠」トグルが整理され、切り抜きと構図・安全枠がそれぞれ 1 導線へ統一される", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Unified_Crop_And_SafeZone",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "背景写真",
      kind: "image",
      sourcePath: "/samples/hero.jpg",
    });
    const studio = buildMockStudioController(project);

    // PhotoInspector に旧重複クロップは存在せず、切り抜き・傾き補正（枠編集導線付き）の 1 か所のみ
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "cropStraighten" }),
    );
    expect(inspectorHtml).toContain('data-testid="photo-inspector-crop-straighten-section"');
    expect(inspectorHtml).toContain('data-inspector-pill="cropStraighten"');
    expect(inspectorHtml).toContain('data-testid="photo-crop-frame-edit-btn"');
    expect(inspectorHtml).toContain("切り抜き・傾き補正");
    expect(inspectorHtml).toContain('data-testid="crop-straighten-panel"');
    expect(inspectorHtml).not.toContain('data-testid="photo-inspector-crop-section"');
    expect(inspectorHtml).not.toContain('data-inspector-pill="crop"');
    expect(inspectorHtml).not.toContain('data-testid="photo-crop-toggle"');
    expect(inspectorHtml).not.toContain("クロップ (X / Y / W / H)");

    // 旧 initialOpenSection="crop" 指定でも統合済みの切り抜き・傾き補正へフォールバックする
    const legacyCropHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "crop" }),
    );
    expect(legacyCropHtml).toContain('data-active-section="cropStraighten"');
    assertSectionVisibility(legacyCropHtml, "photo-inspector-crop-straighten-section", true);

    // 上部 PhotoOptionBar から重複していた「安全枠」ボタンがなくなり、PhotoViewport 右下の「構図・安全枠」1 導線へ統一される
    const optionBarHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(optionBarHtml).toContain("ルーラー");
    expect(optionBarHtml).toContain("前後比較");
    expect(optionBarHtml).not.toContain(">安全枠<");
    expect(optionBarHtml).not.toContain("安全枠・3分割ガイド表示");

    const viewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(viewportHtml).toContain('data-testid="photo-safe-zone-toggle"');
    expect(viewportHtml).toContain("構図・安全枠");
  });

  it("シナリオ 3: 新設 5 ツール（自由なげなわ・多角形なげなわ・スポット修復・コピースタンプ・ペン）を選ぶと PhotoOptionBar に正しいツール名と専用操作項目が表示される", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Photo_OptionBar_All_Tools",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "レタッチ対象",
      kind: "image",
      sourcePath: "/samples/retouch.jpg",
    });
    const studio = buildMockStudioController(project);

    const expectedTools: ReadonlyArray<{
      tool: Exclude<
        ExtendedPhotoToolId,
        "select" | "move" | "crop" | "eyedropper" | "text" | "hand" | "zoom"
      >;
      title: string;
      controlsTestId: string;
      requiredSnippets: readonly string[];
    }> = [
      {
        tool: "lasso",
        title: "自由なげなわ (L)",
        controlsTestId: "lasso-option-controls",
        requiredSnippets: ["フェザー", "自由", "多角形", "中抜き"],
      },
      {
        tool: "polygonal_lasso",
        title: "多角形なげなわ (Shift+L)",
        controlsTestId: "lasso-option-controls",
        requiredSnippets: ["フェザー", "多角形", "頂点クリックで直線選択"],
      },
      {
        tool: "healing",
        title: "スポット修復ブラシ (J)",
        controlsTestId: "healing-option-controls",
        requiredSnippets: [
          "スポット修復半径",
          "スポット修復不透明度",
          "スポット修復ハードネス",
          "[ / ]",
        ],
      },
      {
        tool: "clone",
        title: "コピースタンプ (S)",
        controlsTestId: "clone-option-controls",
        requiredSnippets: [
          "Alt+クリックで参照元を指定",
          "コピースタンプ半径",
          "コピースタンプ不透明度",
          "コピースタンプハードネス",
        ],
      },
      {
        tool: "pen",
        title: "ペンツール (P)",
        controlsTestId: "pen-option-controls",
        requiredSnippets: ["ペンパスフェザー (px)", "標準", "中抜き", "クリックでアンカー追加"],
      },
    ];

    for (const item of expectedTools) {
      expect(formatPhotoOptionBarToolTitle(item.tool)).toBe(item.title);
      photoProActions.setExtendedTool(item.tool);
      const html = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
      expect(html).toContain('data-testid="photo-option-bar-tool-title"');
      expect(html).toContain(`data-active-tool="${item.tool}"`);
      expect(html).toContain(`>${item.title}<`);
      expect(html).not.toContain(">選択 (V)<");
      expect(html).toContain(`data-testid="${item.controlsTestId}"`);
      for (const snippet of item.requiredSnippets) {
        expect(html).toContain(snippet);
      }
    }

    // コピースタンプ参照元を指定すると OptionBar に参照座標が表示され、ペンツールで下書き追加するとアンカー数と確定ボタンが出る
    photoProActions.setExtendedTool("clone");
    photoProActions.setCloneSource({ x: 320, y: 240 });
    const cloneWithSourceHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(cloneWithSourceHtml).toContain("参照元 X:320 Y:240");

    photoProActions.setExtendedTool("pen");
    photoProActions.addPenAnchor(100, 100);
    photoProActions.addPenAnchor(400, 100);
    photoProActions.addPenAnchor(250, 350);
    const penDraftHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(penDraftHtml).toContain("アンカー 3点");
    expect(penDraftHtml).toContain("パス確定");

    // 選択範囲ツールもツールバーショートカット (R) と一致する
    photoProActions.setExtendedTool("marquee");
    const marqueeHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(marqueeHtml).toContain(">選択範囲 (R)<");
  });

  it("シナリオ 4: レベル補正と HSL ミキサーの編集内容が photoProStore と localStorage に保持され、Photo -> Timeline -> Photo 切替や再読込後も失われない", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseA = await client.createProject({
      name: "Photo_Levels_HSL_Persist_A",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const projectA = await client.addLayer({
      projectId: baseA.id,
      name: "夕景カット",
      kind: "image",
      sourcePath: "/samples/sunset.jpg",
    });
    const projectB = await client.createProject({
      name: "Photo_Levels_HSL_Persist_B",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });

    const editedLevels = {
      ...createDefaultLevelsState(),
      rgb: {
        inputBlack: 24,
        gamma: 1.35,
        inputWhite: 238,
        outputBlack: 8,
        outputWhite: 248,
      },
    };
    const editedHsl = updateHslBand(
      updateHslBand(createDefaultHslMixerState(), "red", {
        hue: 18,
        saturation: 35,
        lightness: 6,
      }),
      "blue",
      { saturation: -30 },
    );

    // 1. Photo 編集画面でレベル補正・HSL を変更してストアへ反映
    photoProActions.setLevels(editedLevels, projectA.id);
    photoProActions.setHslMixer(editedHsl, projectA.id);

    const beforeSwitchHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudioController(projectA, { workspace: "photo" }),
        initialOpenSection: "levelsHsl",
      }),
    );
    expect(beforeSwitchHtml).toContain('data-testid="inspector-levels-hsl-modified-dot"');
    expect(beforeSwitchHtml).toContain("8 〜 248");
    expect(beforeSwitchHtml).toContain('data-hsl-modified="red"');
    expect(beforeSwitchHtml).toContain('data-hsl-modified="blue"');

    // 2. Photo -> Timeline -> Photo 切替を模擬（PhotoInspector アンマウント＆別ワークスペース経由後に新規マウント）
    const timelineStudio = buildMockStudioController(projectA, { workspace: "timeline" });
    expect(timelineStudio.workspace).toBe("timeline");

    const afterReturnHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudioController(projectA, { workspace: "photo" }),
        initialOpenSection: "levelsHsl",
      }),
    );
    expect(afterReturnHtml).toContain('data-testid="inspector-levels-hsl-modified-dot"');
    expect(afterReturnHtml).toContain("8 〜 248");
    expect(afterReturnHtml).toContain('data-hsl-modified="red"');
    expect(afterReturnHtml).toContain('data-hsl-modified="blue"');
    expect(resolveProjectLevels(getPhotoProState(), projectA.id)).toEqual(editedLevels);
    expect(resolveProjectHslMixer(getPhotoProState(), projectA.id)).toEqual(editedHsl);

    // 3. 別プロジェクト B は独立しており、プロジェクト A のレベル/HSL が漏れない
    const projectBHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudioController(projectB, { workspace: "photo" }),
        initialOpenSection: "levelsHsl",
      }),
    );
    expect(projectBHtml).not.toContain('data-testid="inspector-levels-hsl-modified-dot"');
    expect(projectBHtml).toContain("0 〜 255");

    // 4. localStorage 永続化と再読込後の復元を確認
    const saved = storage.getItem("shitateya.photo.levelsHsl.v1");
    expect(saved).not.toBeNull();
    expect(saved).toContain(projectA.id);

    photoProActions.resetPhotoProState({ clearStorage: false });
    expect(resolveProjectLevels(getPhotoProState(), projectA.id)).toEqual(
      createDefaultLevelsState(),
    );

    photoProActions.hydrateLevelsHslFromStorage();
    expect(resolveProjectLevels(getPhotoProState(), projectA.id)).toEqual(editedLevels);
    expect(resolveProjectHslMixer(getPhotoProState(), projectA.id)).toEqual(editedHsl);

    // 5. 初期化操作でニュートラル状態へ戻せる
    photoProActions.resetLevelsAndHsl(projectA.id);
    const resetHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudioController(projectA, { workspace: "photo" }),
        initialOpenSection: "levelsHsl",
      }),
    );
    expect(resetHtml).not.toContain('data-testid="inspector-levels-hsl-modified-dot"');
  });
});
