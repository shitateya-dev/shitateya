import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  executeLayerBlendModeChange,
  executeLayerCompSwitch,
  LAYER_FILTER_OPTIONS,
  LayersPanel,
  resolveLayerThumbnailUrl,
} from "../features/layers/LayersPanel";
import { captureLayerComp, saveLayerComps } from "../features/layers/layerCompsEngine";
import { layerGroupActions } from "../features/layers/layerGroupStore";
import { computeReorderedLayerIds } from "../features/layers/layerOrder";
import { photoProActions } from "../features/photo/photoProStore";
import type { LayerDto_Serialize, ProjectSnapshotDto_Serialize } from "../generated/bindings";

function installMockLocalStorage(): void {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    },
  });
}

function buildLaptopStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noopAsync = async () => {};
  return {
    clientMode: "web",
    workspace: "photo",
    setWorkspace: () => {},
    activeStudioMode: "photo",
    setActiveStudioMode: () => {},
    density: "laptop",
    compactDrawer: "none",
    setCompactDrawer: () => {},
    docksHidden: false,
    setDocksHidden: () => {},
    project,
    timeline: null,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: () => {},
    selectedClipId: null,
    setSelectedClipId: () => {},
    selectedClipIds: [],
    setSelectedClipIds: () => {},
    activeTool: "select",
    setActiveTool: () => {},
    timelineTool: "select",
    setTimelineTool: () => {},
    timelineZoom: 1,
    setTimelineZoom: () => {},
    magneticSnap: true,
    setMagneticSnap: () => {},
    activeTrackId: null,
    setActiveTrackId: () => {},
    timelineSelection: null,
    setTimelineSelection: () => {},
    zoom: 1,
    setZoom: () => {},
    fitMode: true,
    setFitMode: () => {},
    showRulers: true,
    setShowRulers: () => {},
    compareBefore: false,
    setCompareBefore: () => {},
    playing: false,
    setPlaying: () => {},
    playheadMs: 0,
    setPlayheadMs: () => {},
    inPointMs: null,
    setInPointMs: () => {},
    outPointMs: null,
    setOutPointMs: () => {},
    cursorInfo: null,
    setCursorInfo: () => {},
    histogram: null,
    setHistogram: () => {},
    loadedImages: new Map(),
    mediaThumbUrls: new Map(),
    mediaAssets: [],
    exportModalOpen: false,
    setExportModalOpen: () => {},
    busy: false,
    lastError: null,
    clearError: () => {},
    updateLayer: noopAsync,
    moveLayerOrder: noopAsync,
    addLayerOfKind: noopAsync,
    duplicateLayer: noopAsync,
    removeLayer: noopAsync,
    importPsdFromFile: noopAsync,
    importPsdViaDialog: noopAsync,
    ...overrides,
  } as unknown as StudioStateController;
}

async function createFourLayerPhotoProject(): Promise<ProjectSnapshotDto_Serialize> {
  const client = createBrowserStudioClient();
  let project = await client.createProject({
    name: "ノートPCサムネ制作",
    canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
  });
  project = await client.addLayer({
    projectId: project.id,
    name: "背景写真",
    kind: "image",
    sourcePath: "/samples/bg.png",
  });
  project = await client.addLayer({
    projectId: project.id,
    name: "メイン見出し",
    kind: "text",
    sourcePath: null,
    textSpec: {
      text: "新着特集",
      fontFamily: "Hiragino Sans",
      fontSize: 72,
      colorHex: "#FFFFFF",
      outlineColorHex: "#141518",
      outlineWidth: 4,
      align: "center",
      lineHeight: 1.2,
    },
  });
  project = await client.addLayer({
    projectId: project.id,
    name: "アクセント枠",
    kind: "solid_fill",
    sourcePath: null,
    fillHex: "#38ADC4",
  });
  project = await client.addLayer({
    projectId: project.id,
    name: "装飾ライン",
    kind: "solid_fill",
    sourcePath: null,
    fillHex: "#E0A84F",
  });
  return project;
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  layerGroupActions.resetLayerGroupStore();
});

describe("Issue #290: ノートPC画面（1280×720）で写真編集のレイヤー一覧を押し潰さず快適に視認・操作できるシナリオ", () => {
  it("シナリオ 1: 初期表示でタブ統合ヘッダー・1行合成＆不透明度バー・検索欄折りたたみにより上部固定領域を最小化し、4枚のレイヤー一覧を即座に表示する", async () => {
    installMockLocalStorage();
    const project = await createFourLayerPhotoProject();
    const topLayer = project.layers[project.layers.length - 1];
    const studio = buildLaptopStudioController(project, {
      selectedLayerId: topLayer.id,
    });

    const html = renderToStaticMarkup(createElement(LayersPanel, { studio }));

    // 1. 統合単一行ヘッダーにモード切替タブ（件数付き）と操作ボタン群が集約されている
    expect(html).toContain('data-testid="layers-panel-header"');
    expect(html).toContain('data-testid="layers-panel-mode-tabs"');
    expect(html).toContain('data-testid="layers-panel-tab-layers"');
    expect(html).toContain('data-testid="layers-panel-tab-comps"');
    expect(html).toContain("レイヤー (4)");
    expect(html).toContain("バリエーション (0)");
    expect(html).toContain('data-testid="create-layer-group-btn"');
    expect(html).toContain('aria-label="レイヤーを上へ"');
    expect(html).toContain('aria-label="レイヤーを下へ"');
    expect(html).toContain('aria-label="レイヤーを複製"');
    expect(html).toContain('aria-label="レイヤーを削除"');

    // 2. ブレンドモードと不透明度がコンパクトな1行バーに収まっている
    expect(html).toContain('data-testid="layers-blend-opacity-bar"');
    expect(html).toContain('data-testid="layer-blend-mode-select"');
    expect(html).toContain('aria-label="不透明度"');
    expect(html).toContain('data-testid="layer-opacity-value"');
    expect(html).toContain("100%");

    // 3. 検索・絞り込みバーは既定で閉じられており、トグルアイコンから展開できる
    expect(html).toContain('data-testid="layers-filter-toggle-btn"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-testid="layers-filter-bar"');

    // 4. 追加した4枚のレイヤーがすべて一覧に描画されている
    expect(html).toContain('aria-label="レイヤー一覧"');
    expect(html).toContain("背景写真");
    expect(html).toContain("メイン見出し");
    expect(html).toContain("アクセント枠");
    expect(html).toContain("装飾ライン");
  });

  it("シナリオ 2: 検索トグル展開時または検索・種別絞り込み適用時に検索バーが表示され、件数と該当レイヤーを正確に絞り込める", async () => {
    installMockLocalStorage();
    const project = await createFourLayerPhotoProject();
    const studio = buildLaptopStudioController(project);

    // 検索トグルを展開した状態では検索欄と5種フィルタタブが表示される
    const expandedHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio, initialFilterOpen: true }),
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('data-testid="layers-filter-bar"');
    expect(expandedHtml).toContain('aria-label="レイヤー検索"');
    expect(expandedHtml).toContain('aria-label="レイヤー種類フィルタ"');
    for (const opt of LAYER_FILTER_OPTIONS) {
      expect(expandedHtml).toContain(`data-layer-filter="${opt.id}"`);
    }

    // 種別絞り込み適用時は自動的にバーが開き、ヘッダー件数も「レイヤー (2/4)」へ更新される
    const shapeFilteredHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio, initialKindFilter: "shape" }),
    );
    expect(shapeFilteredHtml).toContain('data-testid="layers-filter-bar"');
    expect(shapeFilteredHtml).toContain("レイヤー (2/4)");
    expect(shapeFilteredHtml).toContain("アクセント枠");
    expect(shapeFilteredHtml).toContain("装飾ライン");
    expect(shapeFilteredHtml).not.toContain("背景写真");

    // キーワード検索適用時も自動的にバーが開き、一致レイヤーのみ表示される
    const queryFilteredHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio, initialSearchQuery: "見出し" }),
    );
    expect(queryFilteredHtml).toContain('data-testid="layers-filter-bar"');
    expect(queryFilteredHtml).toContain("レイヤー (1/4)");
    expect(queryFilteredHtml).toContain("メイン見出し");
    expect(queryFilteredHtml).not.toContain("装飾ライン");
  });

  it("シナリオ 3: コンパクト化後もブレンドモード変更・順序入れ替え・グループ化・バリエーション切替がすべて破綻なく連動する", async () => {
    installMockLocalStorage();
    const project = await createFourLayerPhotoProject();
    const updatedCalls: Array<{ layerId: string; patch: Record<string, unknown> }> = [];

    const studio = buildLaptopStudioController(project, {
      updateLayer: async (layerId, patch) => {
        updatedCalls.push({ layerId, patch: patch as Record<string, unknown> });
      },
    });

    const textLayer = project.layers.find((l) => l.name === "メイン見出し") as LayerDto_Serialize;
    const shapeLayer = project.layers.find((l) => l.name === "アクセント枠") as LayerDto_Serialize;

    // 1. ブレンドモード変更が実更新へ配線される
    const blendResult = await executeLayerBlendModeChange(studio, textLayer, "screen");
    expect(blendResult?.backendBlendMode).toBe("screen");
    expect(updatedCalls).toContainEqual({
      layerId: textLayer.id,
      patch: { blendMode: "screen" },
    });

    // 2. ドラッグ並び替え計算が正しく順序を入れ替える
    const reordered = computeReorderedLayerIds(
      project.layers.map((l) => l.id),
      textLayer.id,
      shapeLayer.id,
      "above",
    );
    expect(reordered).not.toBeNull();
    expect(reordered?.indexOf(textLayer.id)).toBeGreaterThan(
      reordered?.indexOf(shapeLayer.id) ?? -1,
    );

    // 3. グループ作成と所属が反映される
    const group = layerGroupActions.createGroup(project.id, { name: "見出しパーツ" });
    layerGroupActions.assignLayerToGroup(project.id, textLayer.id, group.id);
    const groupedHtml = renderToStaticMarkup(createElement(LayersPanel, { studio }));
    expect(groupedHtml).toContain("見出しパーツ");
    expect(groupedHtml).toContain('data-layer-indented="true"');

    // 4. バリエーション（レイヤーカンプ）保存・切替タブ表示・適用が動作する
    const compA = captureLayerComp("通常案", project.layers, {
      id: "comp_default",
      now: "2026-12-21T12:00:00.000Z",
    });
    saveLayerComps(project.id, [compA]);
    const compsTabHtml = renderToStaticMarkup(
      createElement(LayersPanel, {
        studio,
        initialPanelTab: "comps",
        initialActiveCompId: compA.id,
      }),
    );
    expect(compsTabHtml).toContain("バリエーション (1)");
    expect(compsTabHtml).toContain('data-testid="layer-comps-panel"');
    expect(compsTabHtml).toContain("通常案");

    const mutatedLayers = project.layers.map((layer) =>
      layer.id === textLayer.id ? { ...layer, visible: false, opacity: 0.4 } : layer,
    );
    const plan = await executeLayerCompSwitch(studio, compA, mutatedLayers);
    expect(plan.deltas).toContainEqual(
      expect.objectContaining({ layerId: textLayer.id, visible: true, opacity: 1 }),
    );
  });

  it("シナリオ 4 (Issue #340): ブラウザ環境では shitateya-media:// サムネイルURIを画像要素へ渡さずデータURL読込後に欠けなく表示し、index.html にインラインSVGファビコンを持つ", async () => {
    installMockLocalStorage();
    const project = await createFourLayerPhotoProject();
    const bgLayer = project.layers.find((l) => l.name === "背景写真") as LayerDto_Serialize;
    const desktopThumbAsset = {
      id: "asset_bg_1",
      name: "bg.png",
      path: bgLayer.sourcePath ?? "local://bg.png",
      kind: "image" as const,
      durationMs: null,
      width: 1280,
      height: 720,
      fps: null,
      fileSizeBytes: 1024,
      thumbnailUri: "shitateya-media://localhost/media-thumb/proj_001/asset_001",
      missing: false,
      waveformPeaks: [],
    };

    // 1. ブラウザ環境でデータURL読込前: shitateya-media:// は絶対に返さず img にも出力しない
    const browserBeforeLoadStudio = buildLaptopStudioController(project, {
      clientMode: "browser",
      mediaAssets: [desktopThumbAsset],
      mediaThumbUrls: new Map(),
      loadedImages: new Map(),
    });
    expect(resolveLayerThumbnailUrl(bgLayer, browserBeforeLoadStudio)).toBeNull();
    const htmlBeforeLoad = renderToStaticMarkup(
      createElement(LayersPanel, { studio: browserBeforeLoadStudio }),
    );
    expect(htmlBeforeLoad).not.toContain("shitateya-media://");

    // 2. ブラウザ環境でデータURL読込後: data:image/png がレイヤーサムネイルへ正しく表示される
    const dataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const browserLoadedStudio = buildLaptopStudioController(project, {
      clientMode: "browser",
      mediaAssets: [desktopThumbAsset],
      mediaThumbUrls: new Map([[desktopThumbAsset.path, dataUrl]]),
      loadedImages: new Map(),
    });
    expect(resolveLayerThumbnailUrl(bgLayer, browserLoadedStudio)).toBe(dataUrl);
    const htmlAfterLoad = renderToStaticMarkup(
      createElement(LayersPanel, { studio: browserLoadedStudio }),
    );
    expect(htmlAfterLoad).toContain(dataUrl);
    expect(htmlAfterLoad).not.toContain("shitateya-media://");

    // 3. Tauri デスクトップ環境では引き続きカスタムプロトコルサムネイルを利用できる
    const tauriStudio = buildLaptopStudioController(project, {
      clientMode: "tauri",
      mediaAssets: [desktopThumbAsset],
      mediaThumbUrls: new Map(),
      loadedImages: new Map(),
    });
    expect(resolveLayerThumbnailUrl(bgLayer, tauriStudio)).toBe(desktopThumbAsset.thumbnailUri);

    // 4. index.html にインライン SVG ファビコンが設定されており /favicon.ico 404 を起こさない
    const indexHtml = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
    expect(indexHtml).toMatch(/<link[^>]*rel="icon"[^>]*href="data:image\/svg\+xml,/);
  });
});
