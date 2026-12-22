import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { ensurePsdExtension, type StudioClient, ZERO_COLOR_ADJUSTMENT } from "../app/studioTypes";
import { executePhotoPsdExport, type StudioStateController } from "../app/useStudioState";
import {
  COLOR_GRADE_PRESETS,
  detectActiveColorPreset,
  parseClampedNumericInput,
  resolveColorPresetAdjustment,
} from "../features/inspector/colorPresets";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { LayersPanel } from "../features/layers/LayersPanel";
import { computeReorderedLayerIds } from "../features/layers/layerOrder";
import {
  createInitialCropBox,
  MIN_CROP_SIZE,
  resizeCropBoxByHandle,
} from "../features/photo/cropGeometry";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import {
  clampSplitRatio,
  computeWheelZoom,
  computeZoomAnchoredPan,
  MAX_VIEWPORT_ZOOM,
  MIN_VIEWPORT_ZOOM,
} from "../features/photo/viewportNavigation";
import { ExportModal, executePhotoExportAction } from "../features/topbar/ExportModal";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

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
      version: "0.0.1",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
    workspace: "photo",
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

describe("Photo ワークスペース プロ向けインタラクティブ GUI 利用者シナリオ (Issue #14)", () => {
  it("シナリオ 1: ワンクリック色調プリセット適用・数値直接入力クランプ・インスペクタ描画", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Preset_Grading_Check",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    expect(COLOR_GRADE_PRESETS.map((p) => p.label)).toEqual([
      "リセット",
      "明るく華やか",
      "シネマ暖色",
      "フィルム調",
      "モノクロ",
    ]);

    // モノクロプリセットを適用し、彩度 -1 と高コントラストが即座に反映される
    const monoAdj = resolveColorPresetAdjustment("monochrome");
    const monoApplied = await client.applyMasterAdjustment({
      projectId: project.id,
      adjustment: monoAdj,
    });
    expect(monoApplied.masterAdjustment.saturation).toBe(-1);
    expect(monoApplied.masterAdjustment.contrast).toBeGreaterThan(0.2);
    expect(detectActiveColorPreset(monoApplied.masterAdjustment)).toBe("monochrome");

    // シネマ暖色へワンクリック切替
    const cinemaApplied = await client.applyMasterAdjustment({
      projectId: project.id,
      adjustment: resolveColorPresetAdjustment("cinema_warm"),
    });
    expect(cinemaApplied.masterAdjustment.temperature).toBeGreaterThan(0.2);
    expect(cinemaApplied.masterAdjustment.vignette).toBeGreaterThan(0.2);
    expect(detectActiveColorPreset(cinemaApplied.masterAdjustment)).toBe("cinema_warm");

    // 手動微調整するとカスタム状態 (activePreset = null) へ遷移する
    const customAdjusted = await client.applyMasterAdjustment({
      projectId: project.id,
      adjustment: { ...cinemaApplied.masterAdjustment, exposure: 0.75 },
    });
    expect(detectActiveColorPreset(customAdjusted.masterAdjustment)).toBeNull();

    // リセットで全項目 0 に戻る
    const resetApplied = await client.applyMasterAdjustment({
      projectId: project.id,
      adjustment: resolveColorPresetAdjustment("reset"),
    });
    expect(resetApplied.masterAdjustment).toEqual(ZERO_COLOR_ADJUSTMENT);
    expect(detectActiveColorPreset(resetApplied.masterAdjustment)).toBe("reset");

    // 数値直接入力のパース・境界クランプ・ステップ丸め
    expect(parseClampedNumericInput("+1.23", -3, 3, 0.05, 2)).toBe(1.25);
    expect(parseClampedNumericInput("9.5", -3, 3, 0.05, 2)).toBe(3);
    expect(parseClampedNumericInput("－0.42", -1, 1, 0.02, 2)).toBe(-0.42);
    expect(parseClampedNumericInput("abc", -1, 1, 0.02, 2)).toBeNull();

    // PhotoInspector に全 5 プリセットボタンが描画される
    const html = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudioController(cinemaApplied),
      }),
    );
    for (const label of ["リセット", "明るく華やか", "シネマ暖色", "フィルム調", "モノクロ"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain("ワンクリック色調プリセット");
  });

  it("シナリオ 2: クロップ枠 4隅＋4辺ハンドルドラッグ計算・境界クランプ・書き出し反映", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Crop_Handles_Check",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    await client.addLayer({
      projectId: project.id,
      name: "Photo Base",
      kind: "image",
      sourcePath: "/samples/photo.png",
    });

    const initial = createInitialCropBox(1920, 1080, null);
    expect(initial).toEqual({ x: 154, y: 86, width: 1613, height: 907, rotationDeg: 0 });

    // 左上隅 (nw) を内側へドラッグ
    const afterNw = resizeCropBoxByHandle(initial, "nw", 100, 50, 1920, 1080);
    expect(afterNw.x).toBe(254);
    expect(afterNw.y).toBe(136);
    expect(afterNw.width).toBe(1513);
    expect(afterNw.height).toBe(857);

    // 右辺 (e) と下辺 (s) を外側へ大きくドラッグしてもキャンバス内に収まる
    const clampedRight = resizeCropBoxByHandle(afterNw, "e", 5000, 0, 1920, 1080);
    expect(clampedRight.x + clampedRight.width).toBe(1920);
    const clampedBottom = resizeCropBoxByHandle(clampedRight, "s", 0, 5000, 1920, 1080);
    expect(clampedBottom.y + clampedBottom.height).toBe(1080);

    // 極端に縮小しても最小サイズ (16px) を下回らない
    const tiny = resizeCropBoxByHandle(initial, "se", -4000, -4000, 1920, 1080);
    expect(tiny.width).toBe(MIN_CROP_SIZE);
    expect(tiny.height).toBe(MIN_CROP_SIZE);

    // 枠内ドラッグ (move) でサイズを変えずキャンバス内を移動できる
    const moved = resizeCropBoxByHandle(afterNw, "move", -500, -500, 1920, 1080);
    expect(moved.x).toBe(0);
    expect(moved.y).toBe(0);
    expect(moved.width).toBe(afterNw.width);
    expect(moved.height).toBe(afterNw.height);

    // 確定したクロップが書き出しサイズへ反映される
    const cropped = await client.applyCrop({
      projectId: project.id,
      crop: afterNw,
    });
    expect(cropped.crop?.width).toBe(1513);
    expect(cropped.crop?.height).toBe(857);

    const exported = await client.exportImage({
      projectId: project.id,
      outputPath: "cropped_output.png",
      format: "png",
    });
    expect(exported.width).toBe(1513);
    expect(exported.height).toBe(857);

    // クロップツール選択中のビューポートに 4隅＋4辺ハンドルと確定・キャンセルが出現する
    const cropHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildMockStudioController(cropped, { activeTool: "crop" }),
      }),
    );
    for (const handle of ["nw", "ne", "sw", "se", "n", "s", "w", "e"]) {
      expect(cropHtml).toContain(`data-crop-handle="${handle}"`);
    }
    expect(cropHtml).toContain("確定");
    expect(cropHtml).toContain("キャンセル");
  });

  it("シナリオ 3: レイヤー HTML5 ドラッグ＆ドロップ並び替え順序計算とロック・インライン名前変更 UI", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Layer_DnD_Check",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    await client.addLayer({
      projectId: project.id,
      name: "Base Photo",
      kind: "image",
      sourcePath: "/samples/base.png",
    });
    await client.addLayer({
      projectId: project.id,
      name: "Accent Grade",
      kind: "adjustment",
      sourcePath: null,
    });
    const withPsd = await client.importPsd({
      projectId: project.id,
      psdPath: "/samples/layout.psd",
    });
    expect(withPsd.layers.length).toBeGreaterThanOrEqual(4);

    const ids = withPsd.layers.map((l) => l.id);
    const bottomId = ids[0];
    const topId = ids[ids.length - 1];
    const secondFromTopId = ids[ids.length - 2];

    // 最背面レイヤーを最前面レイヤーの上 (above) へドロップ -> 最前面 (配列末尾) へ移動
    const movedToTop = computeReorderedLayerIds(ids, bottomId, topId, "above");
    expect(movedToTop).not.toBeNull();
    expect(movedToTop?.[movedToTop.length - 1]).toBe(bottomId);

    // 最前面レイヤーを2番目レイヤーの下 (below) へドロップ
    const movedBelowSecond = computeReorderedLayerIds(ids, topId, secondFromTopId, "below");
    expect(movedBelowSecond).not.toBeNull();
    expect(movedBelowSecond?.[movedBelowSecond.length - 1]).toBe(secondFromTopId);
    expect(movedBelowSecond?.[movedBelowSecond.length - 2]).toBe(topId);

    // 実質移動しないドロップ (最前面を2番目の上へドロップ) は null
    expect(computeReorderedLayerIds(ids, topId, secondFromTopId, "above")).toBeNull();

    // 計算した順序をクライアントへ適用し、Z順が更新される
    if (movedToTop) {
      const reordered = await client.reorderLayers({
        projectId: project.id,
        orderedLayerIds: movedToTop,
      });
      expect(reordered.layers[reordered.layers.length - 1].id).toBe(bottomId);

      // LayersPanel がドラッグ可能行・ロック切替ボタンを含んで描画される
      const layersHtml = renderToStaticMarkup(
        createElement(LayersPanel, {
          studio: buildMockStudioController(reordered),
        }),
      );
      expect(layersHtml).toContain('draggable="true"');
      expect(layersHtml).toContain("のロック切替");
      expect(layersHtml).toContain("ダブルクリックで名前変更");
    }
  });

  it("シナリオ 4: ホイールズーム (10%〜800%)・前後比較スプリット・空キャンバス案内表示", async () => {
    // ホイールズーム境界 (10%〜800%) とカーソル基準パン補正
    let zoom = 1;
    for (let i = 0; i < 40; i += 1) {
      zoom = computeWheelZoom(zoom, -120, false);
    }
    expect(zoom).toBe(MAX_VIEWPORT_ZOOM);

    for (let i = 0; i < 80; i += 1) {
      zoom = computeWheelZoom(zoom, 120, true);
    }
    expect(zoom).toBe(MIN_VIEWPORT_ZOOM);

    const anchoredPan = computeZoomAnchoredPan({ x: 0, y: 0 }, { x: 100, y: -50 }, 1, 2);
    expect(anchoredPan).toEqual({ x: -100, y: 50 });

    // スプリット比率のクランプ
    expect(clampSplitRatio(-0.5)).toBe(0.02);
    expect(clampSplitRatio(1.5)).toBe(0.98);
    expect(clampSplitRatio(0.62)).toBe(0.62);

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Viewport_Empty_And_Split",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    // 空キャンバス (レイヤー 0 枚) 時は架空画像を出さず落ち着いたプロ仕様の案内を表示する
    const emptyProject: ProjectSnapshotDto_Serialize = {
      ...project,
      layers: [],
    };
    const emptyHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildMockStudioController(emptyProject),
      }),
    );
    expect(emptyHtml).toContain("画像を追加");
    expect(emptyHtml).toContain("PSD 読込");
    expect(emptyHtml).toContain("新規作成");
    expect(emptyHtml).not.toContain('aria-label="Photo プレビューキャンバス"');

    // レイヤーあり + 前後比較モード ON 時はスプリットバーと補正前/補正後ラベルが表示される
    const projectWithLayer = await client.addLayer({
      projectId: project.id,
      name: "Portrait",
      kind: "image",
      sourcePath: "/samples/portrait.png",
    });
    const splitHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildMockStudioController(projectWithLayer, { compareBefore: true }),
      }),
    );
    expect(splitHtml).toContain("原本");
    expect(splitHtml).toContain("調整後");
    expect(splitHtml).toContain('aria-label="前後比較スプリット位置"');
    expect(splitHtml).toContain("800%");
    expect(splitHtml).toContain("10%");
  });

  it("シナリオ 5: ExportModal で PSD (レイヤー保持) 選択・Tauri 保存ダイアログ／Browser 両モード書き出し (Issue #2)", async () => {
    const browserClient = createBrowserStudioClient();
    const project = await browserClient.createProject({
      name: "Autumn_Poster",
      canvas: { width: 1200, height: 800, fps: 30, backgroundHex: "#141518" },
    });
    await browserClient.addLayer({
      projectId: project.id,
      name: "背景写真",
      kind: "image",
      sourcePath: "/samples/autumn_bg.png",
    });
    await browserClient.addLayer({
      projectId: project.id,
      name: "乗算シャドウ",
      kind: "image",
      sourcePath: "/samples/shadow.png",
    });
    const withCrop = await browserClient.applyCrop({
      projectId: project.id,
      crop: { x: 100, y: 50, width: 1000, height: 700, rotationDeg: 0 },
    });

    // 1. ExportModal に PNG / JPEG / WEBP と並び「PSD (レイヤー保持)」が表示され、レイヤー数と注意文が出る
    const modalHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio: buildMockStudioController(withCrop, { exportModalOpen: true }),
        initialPhotoFormat: "psd",
      }),
    );
    expect(modalHtml).toContain('data-export-format="png"');
    expect(modalHtml).toContain('data-export-format="jpeg"');
    expect(modalHtml).toContain('data-export-format="webp"');
    expect(modalHtml).toContain('data-export-format="psd"');
    expect(modalHtml).toContain("PSD (レイヤー保持)");
    expect(modalHtml).toContain("2 レイヤー");
    expect(modalHtml).toContain("PSD を書き出す");
    expect(modalHtml).toContain("1000 × 700 px");

    // 2. 拡張子正規化
    expect(ensurePsdExtension("Autumn_Poster")).toBe("Autumn_Poster.psd");
    expect(ensurePsdExtension("Autumn_Poster.png")).toBe("Autumn_Poster.psd");
    expect(ensurePsdExtension("/exports/final.psd")).toBe("/exports/final.psd");

    // 3. Browser モードでの PSD 書き出し (ExportModal アクション経由)
    let browserExportedPath = "";
    let browserLayerCount = 0;
    const browserActionOk = await executePhotoExportAction(
      {
        exportPhotoImage: async () => null,
        exportPhotoPsd: async (outputName) => {
          const res = await executePhotoPsdExport(browserClient, withCrop.id, outputName);
          if (res) {
            browserExportedPath = res.outputPath;
            browserLayerCount = res.layerCount;
          }
          return res;
        },
      },
      "psd",
      "Autumn_Poster",
    );
    expect(browserActionOk).toBe(true);
    expect(browserExportedPath).toBe("Autumn_Poster.psd");
    expect(browserLayerCount).toBe(2);

    // 4. Tauri モードでの .psd 保存ダイアログ指定とキャンセル処理
    const dialogCalls: {
      title: string;
      filters?: { name: string; extensions: string[] }[];
      defaultName?: string;
      save?: boolean;
    }[] = [];
    const exportedPayloads: { projectId: string; outputPath: string }[] = [];

    const mockTauriClient: StudioClient = {
      ...browserClient,
      mode: "tauri",
      async pickFilePath(options) {
        dialogCalls.push(options);
        return "/Users/creator/Desktop/Autumn_Poster_final";
      },
      async exportPsd(input) {
        exportedPayloads.push(input);
        return browserClient.exportPsd(input);
      },
    };

    const tauriResult = await executePhotoPsdExport(mockTauriClient, withCrop.id, "Autumn_Poster");
    expect(dialogCalls).toHaveLength(1);
    expect(dialogCalls[0].save).toBe(true);
    expect(dialogCalls[0].defaultName).toBe("Autumn_Poster.psd");
    expect(dialogCalls[0].filters).toEqual([{ name: "Photoshop Document", extensions: ["psd"] }]);
    expect(exportedPayloads).toEqual([
      {
        projectId: withCrop.id,
        outputPath: "/Users/creator/Desktop/Autumn_Poster_final.psd",
      },
    ]);
    expect(tauriResult?.width).toBe(1000);
    expect(tauriResult?.height).toBe(700);
    expect(tauriResult?.layerCount).toBe(2);

    // 保存ダイアログでキャンセル時は exportPsd を呼ばず false を返す
    const cancelledTauriClient: StudioClient = {
      ...mockTauriClient,
      async pickFilePath() {
        return null;
      },
    };
    const cancelledOk = await executePhotoExportAction(
      {
        exportPhotoImage: async () => null,
        exportPhotoPsd: (outputName) =>
          executePhotoPsdExport(cancelledTauriClient, withCrop.id, outputName),
      },
      "psd",
      "Autumn_Poster",
    );
    expect(cancelledOk).toBe(false);
    expect(exportedPayloads).toHaveLength(1);

    // 5. 既存の PNG 書き出し経路が壊れていないこと
    const pngOk = await executePhotoExportAction(
      {
        exportPhotoImage: (format, outputName) =>
          browserClient.exportImage({
            projectId: withCrop.id,
            outputPath: `${outputName}.${format}`,
            format,
          }),
        exportPhotoPsd: async () => null,
      },
      "png",
      "Autumn_Poster",
    );
    expect(pngOk).toBe(true);
  });

  it("シナリオ 6: すべての <select> と <option> が暗い外観・明るい外観の双方で高コントラストかつ原生ボタン上書き防止を備える (Issue #423)", async () => {
    const themeCss = fs.readFileSync(path.resolve(process.cwd(), "src/styles/theme.css"), "utf8");

    // 1. appearance: none と SVG シェブロン、color-scheme: dark、暗/明テーマ用トークン定義を検証
    expect(themeCss).toContain("appearance: none;");
    expect(themeCss).toContain("-webkit-appearance: none;");
    expect(themeCss).toContain("color-scheme: dark;");
    expect(themeCss).toContain("@media (prefers-color-scheme: light)");
    expect(themeCss).toContain('[data-theme="light"]');
    expect(themeCss).toContain("select:hover");
    expect(themeCss).toContain("select:focus-visible");
    expect(themeCss).toContain("select:disabled");
    expect(themeCss).toContain("select option");
    expect(themeCss).toContain("select option:checked");

    // 2. CSS トークンの WCAG コントラスト比を数学的に検証（通常/ホバー/フォーカス/候補 >= 7:1、無効 >= 4.5:1）
    const hexToLuminance = (hex: string): number => {
      const clean = hex.replace("#", "");
      const [r, g, b] = [0, 2, 4].map((offset) => {
        const c = Number.parseInt(clean.slice(offset, offset + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrastRatio = (fg: string, bg: string): number => {
      const l1 = hexToLuminance(fg);
      const l2 = hexToLuminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const extractBlock = (pattern: RegExp): Record<string, string> => {
      const match = themeCss.match(pattern);
      expect(match).not.toBeNull();
      const vars: Record<string, string> = {};
      for (const m of (match?.[1] ?? "").matchAll(/(--select-[a-z-]+):\s*(#[0-9a-fA-F]{6})/g)) {
        vars[m[1]] = m[2];
      }
      return vars;
    };

    const darkVars = extractBlock(/:root\s*\{([\s\S]*?)\n\}/);
    const lightMediaVars = extractBlock(
      /@media \(prefers-color-scheme: light\)\s*\{\s*:root\s*\{([\s\S]*?)\n\s*\}\s*\}/,
    );
    const explicitLightVars = extractBlock(/\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);

    for (const palette of [darkVars, lightMediaVars, explicitLightVars]) {
      expect(contrastRatio(palette["--select-fg"], palette["--select-bg"])).toBeGreaterThanOrEqual(
        7.0,
      );
      expect(
        contrastRatio(palette["--select-fg"], palette["--select-bg-hover"]),
      ).toBeGreaterThanOrEqual(7.0);
      expect(
        contrastRatio(palette["--select-fg"], palette["--select-bg-focus"]),
      ).toBeGreaterThanOrEqual(7.0);
      expect(
        contrastRatio(palette["--select-fg-disabled"], palette["--select-bg-disabled"]),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(palette["--select-option-fg"], palette["--select-option-bg"]),
      ).toBeGreaterThanOrEqual(7.0);
      expect(
        contrastRatio(palette["--select-option-checked-fg"], palette["--select-option-checked-bg"]),
      ).toBeGreaterThanOrEqual(6.5);
    }

    // 3. PhotoViewport の倍率プルダウンが bg-transparent を使わず明示的な選択欄トークンで描画される
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Zoom Select Contrast",
      canvas: { width: 1200, height: 800, fps: 30, backgroundHex: "#141518" },
    });
    const viewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, { studio: buildMockStudioController(project) }),
    );
    const zoomSelectMatch = viewportHtml.match(/<select[^>]*data-testid="photo-zoom-select"[^>]*>/);
    expect(zoomSelectMatch).not.toBeNull();
    expect(zoomSelectMatch?.[0]).not.toContain("bg-transparent");
    expect(zoomSelectMatch?.[0]).toContain("bg-[var(--select-bg)]");
  });
});
