import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  clampPhotoWheelLuma,
  clampPhotoWheelPoint,
  computePhotoWheelPointFromDrag,
  createDefaultPhotoColorWheels,
  executeSetPhotoColorWheels,
  fromColorWheelsSpecDto,
  isPhotoColorWheelsNeutral,
  PhotoColorWheelsPanel,
  resetSinglePhotoColorWheel,
  rgbOffsetDtoToWheelVector,
  toColorWheelsSpecDto,
  toSetColorWheelsInput,
  updatePhotoColorWheel,
  wheelVectorToRgbOffsetDto,
} from "../features/inspector/PhotoColorWheelsPanel";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import {
  classifyLayerFilterKind,
  countLayerBrushAndMaskStrokes,
  filterLayersForPanel,
  LAYER_FILTER_OPTIONS,
  LayersPanel,
  resolveLayerColorChipHex,
  resolveLayerThumbnailUrl,
} from "../features/layers/LayersPanel";
import {
  DEFAULT_SHAPE_SPEC,
  DEFAULT_TEXT_SPEC,
  getPhotoProState,
  photoProActions,
  resolveEffectiveProject,
} from "../features/photo/photoProStore";
import type {
  LayerDto_Serialize,
  ProjectSnapshotDto_Serialize,
  SetColorWheelsInput,
} from "../generated/bindings";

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
      version: "0.0.6",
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

afterEach(() => {
  photoProActions.resetPhotoProState();
});

describe("Photo 右ドック強化：3-way カラーホイール IPC ＆ Photoshop 級レイヤーパネル 利用者シナリオ (Issue #25・#27)", () => {
  it("シナリオ 1: 3-way Lift / Gamma / Gain カラーホイールのドラッグ座標計算・RGB 変換・輝度オフセット・個別／全体リセット", () => {
    const initial = createDefaultPhotoColorWheels();
    expect(isPhotoColorWheelsNeutral(initial)).toBe(true);

    // 84x84 円形ホイール上でのドラッグ座標計算（円外ドラッグは半径 1 にクランプ）
    const wheelRect = { left: 100, top: 200, width: 84, height: 84 };
    const centerPt = computePhotoWheelPointFromDrag(142, 242, wheelRect, 6);
    expect(centerPt).toEqual({ x: 0, y: 0 });

    const outOfBounds = computePhotoWheelPointFromDrag(320, 40, wheelRect, 6);
    expect(Math.hypot(outOfBounds.x, outOfBounds.y)).toBeLessThanOrEqual(1.001);
    expect(outOfBounds.x).toBeGreaterThan(0);
    expect(outOfBounds.y).toBeGreaterThan(0);

    // 120度色相環と整合する RGB オフセット変換（2時=赤、6時=緑、10時=青、総和 0 の純色度）
    const warmRed = wheelVectorToRgbOffsetDto({ x: Math.sqrt(3) / 2, y: 0.5, luma: 0.25 });
    expect(warmRed.r).toBe(1);
    expect(warmRed.g).toBe(-0.5);
    expect(warmRed.b).toBe(-0.5);
    expect(warmRed.luma).toBe(0.25);

    const pureGreen = wheelVectorToRgbOffsetDto({ x: 0, y: -1, luma: -0.4 });
    expect(pureGreen.r).toBe(-0.5);
    expect(pureGreen.g).toBe(1);
    expect(pureGreen.b).toBe(-0.5);
    expect(pureGreen.luma).toBe(-0.4);

    const coolBlue = wheelVectorToRgbOffsetDto({ x: -Math.sqrt(3) / 2, y: 0.5, luma: 0 });
    expect(coolBlue.b).toBe(1);
    expect(coolBlue.r).toBe(-0.5);
    expect(coolBlue.g).toBe(-0.5);

    // 境界クランプ（NaN・範囲外値でも [-1, 1] に収まる）
    expect(clampPhotoWheelPoint(Number.NaN, 5)).toEqual({ x: 0, y: 1 });
    expect(clampPhotoWheelLuma(2.5)).toBe(1);
    expect(clampPhotoWheelLuma(-3.2)).toBe(-1);

    // Lift・Gamma・Gain を独立に調整し、DTO 往復変換で値が保持される
    let graded = updatePhotoColorWheel(initial, "lift", { x: -0.35, y: 0.15, luma: -0.18 });
    graded = updatePhotoColorWheel(graded, "gamma", { x: 0.25, y: -0.1, luma: 0.12 });
    graded = updatePhotoColorWheel(graded, "gain", { x: 0.4, y: 0.2, luma: 0.3 });
    expect(isPhotoColorWheelsNeutral(graded)).toBe(false);

    const specDto = toColorWheelsSpecDto(graded);
    const roundTripped = fromColorWheelsSpecDto(specDto);
    expect(roundTripped.lift.x).toBeCloseTo(graded.lift.x, 2);
    expect(roundTripped.lift.y).toBeCloseTo(graded.lift.y, 2);
    expect(roundTripped.lift.luma).toBe(graded.lift.luma);
    expect(roundTripped.gamma.x).toBeCloseTo(graded.gamma.x, 2);
    expect(roundTripped.gain.luma).toBe(graded.gain.luma);

    // 個別リセットは対象輪のみ 0 へ戻し、他 2 輪を維持する
    const afterGammaReset = resetSinglePhotoColorWheel(graded, "gamma");
    expect(afterGammaReset.gamma).toEqual({ x: 0, y: 0, luma: 0 });
    expect(afterGammaReset.lift).toEqual(graded.lift);
    expect(afterGammaReset.gain).toEqual(graded.gain);

    // 全体リセットでニュートラル状態へ復帰する
    const afterResetAll = createDefaultPhotoColorWheels();
    expect(isPhotoColorWheelsNeutral(afterResetAll)).toBe(true);
    expect(rgbOffsetDtoToWheelVector(null)).toEqual({ x: 0, y: 0, luma: 0 });
  });

  it("シナリオ 2: commands.setColorWheels 実 IPC ペイロード変換と Tauri 実行・エラー耐性フォールバック", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "ColorWheels_IPC_Check",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    let wheels = createDefaultPhotoColorWheels();
    wheels = updatePhotoColorWheel(wheels, "lift", { x: -0.4, y: 0.2, luma: -0.15 });
    wheels = updatePhotoColorWheel(wheels, "gain", { x: 0.45, y: 0.15, luma: 0.22 });

    const payload = toSetColorWheelsInput(project.id, wheels);
    expect(payload.projectId).toBe(project.id);
    for (const key of ["lift", "gamma", "gain"] as const) {
      const offset = payload.colorWheels[key];
      expect(offset.r).toBeGreaterThanOrEqual(-1);
      expect(offset.r).toBeLessThanOrEqual(1);
      expect(offset.g).toBeGreaterThanOrEqual(-1);
      expect(offset.g).toBeLessThanOrEqual(1);
      expect(offset.b).toBeGreaterThanOrEqual(-1);
      expect(offset.b).toBeLessThanOrEqual(1);
      expect(offset.luma).toBeGreaterThanOrEqual(-1);
      expect(offset.luma).toBeLessThanOrEqual(1);
    }

    // 正常系：IPC が最新スナップショットを返すと photoProStore の実効プロジェクトへ即座に反映される
    const receivedInputs: SetColorWheelsInput[] = [];
    const mockBackend = {
      setColorWheels: vi.fn(async (input: SetColorWheelsInput) => {
        receivedInputs.push(input);
        return {
          ...project,
          revision: project.revision + 1,
          colorWheels: input.colorWheels,
        };
      }),
    };

    const updated = await executeSetPhotoColorWheels(project.id, wheels, mockBackend);
    expect(mockBackend.setColorWheels).toHaveBeenCalledTimes(1);
    expect(receivedInputs[0]).toEqual(payload);
    expect(updated?.revision).toBe(project.revision + 1);
    expect(updated?.colorWheels).toEqual(payload.colorWheels);

    const effective = resolveEffectiveProject(project, getPhotoProState());
    expect(effective?.revision).toBe(project.revision + 1);
    expect(effective?.colorWheels).toEqual(payload.colorWheels);

    // 異常系：IPC が失敗しても例外を投げず null を返し、ローカル UI を壊さない
    const failingBackend = {
      setColorWheels: vi.fn(async () => {
        throw new Error("Tauri backend unavailable");
      }),
    };
    const fallbackResult = await executeSetPhotoColorWheels(project.id, wheels, failingBackend);
    expect(fallbackResult).toBeNull();
  });

  it("シナリオ 3: PhotoColorWheelsPanel および PhotoInspector 実描画（3 輪 SVG・輝度スライダー・折り畳み構成）", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Inspector_Wheels_Render",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: baseProject.id,
      name: "シネマ背景",
      kind: "image",
      sourcePath: "/samples/cinema.png",
    });

    const gradedWheels = updatePhotoColorWheel(
      updatePhotoColorWheel(createDefaultPhotoColorWheels(), "lift", {
        x: -0.3,
        y: 0.1,
        luma: -0.2,
      }),
      "gain",
      { x: 0.35, y: 0.2, luma: 0.25 },
    );
    const projectWithWheels: ProjectSnapshotDto_Serialize = {
      ...withLayer,
      colorWheels: toColorWheelsSpecDto(gradedWheels),
    };

    const tauriStudio = buildMockStudioController(projectWithWheels, {
      clientMode: "tauri",
    });

    const wheelsHtml = renderToStaticMarkup(
      createElement(PhotoColorWheelsPanel, {
        studio: tauriStudio,
        project: projectWithWheels,
      }),
    );
    expect(wheelsHtml).toContain('data-testid="photo-color-wheels-panel"');
    for (const id of ["lift", "gamma", "gain"]) {
      expect(wheelsHtml).toContain(`data-photo-color-wheel="${id}"`);
      expect(wheelsHtml).toContain(`data-photo-wheel-svg="${id}"`);
      expect(wheelsHtml).toContain(`data-wheel-puck="${id}"`);
    }
    expect(wheelsHtml).toContain("暗部");
    expect(wheelsHtml).toContain("中間");
    expect(wheelsHtml).toContain("明部");
    expect(wheelsHtml).toContain("全リセット");
    expect(wheelsHtml).toContain("調整中");
    expect(wheelsHtml).toContain("IPC リアルタイム同期");
    expect(wheelsHtml).toContain("暗部 (Lift) 輝度");
    expect(wheelsHtml).toContain("中間 (Gamma) 輝度");
    expect(wheelsHtml).toContain("明部 (Gain) 輝度");

    // PhotoInspector に全 5 セクション（トーンカーブ・カラーホイール・色調補正・レイヤー変形/エフェクト・クロップ）が揃う
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: tauriStudio }),
    );
    expect(inspectorHtml).toContain("トーンカーブ (RGB)");
    expect(inspectorHtml).toContain("カラーホイール (Lift / Gamma / Gain)");
    expect(inspectorHtml).toContain("色調補正 (マスター)");
    expect(inspectorHtml).toContain("レイヤー変形・エフェクト");
    expect(inspectorHtml).toContain("切り抜き・傾き補正");
    expect(inspectorHtml).toContain('data-testid="photo-color-wheels-panel"');
  });

  it("シナリオ 4: Photoshop 級レイヤーパネル検索・種類フィルタ・ミニサムネイル／カラーチップ・ブラシ＆マスク数バッジ", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Layers_Pro_Search_And_Badges",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    const imageLayer: LayerDto_Serialize = {
      id: "layer_photo_hero",
      name: "夜景ポートレート",
      kind: "image",
      visible: true,
      opacity: 1,
      blendMode: "normal",
      sourcePath: "/samples/night_portrait.jpg",
      adjustment: baseProject.masterAdjustment,
      locked: false,
      effects: [{ id: "fx_blur_1", enabled: true, effect: { type: "blur", radius: 4 } }],
      brushStrokes: [
        {
          id: "stroke_paint_1",
          mode: "paint",
          colorHex: "#ff8844",
          radiusPx: 18,
          hardness: 0.7,
          opacity: 0.9,
          points: [{ x: 100, y: 120 }],
        },
        {
          id: "stroke_paint_2",
          mode: "paint",
          colorHex: "#44aaff",
          radiusPx: 12,
          hardness: 0.8,
          opacity: 0.8,
          points: [{ x: 160, y: 180 }],
        },
        {
          id: "stroke_mask_1",
          mode: "mask_hide",
          colorHex: "#000000",
          radiusPx: 24,
          hardness: 0.5,
          opacity: 1,
          points: [{ x: 200, y: 200 }],
        },
        {
          id: "stroke_mask_2",
          mode: "mask_reveal",
          colorHex: "#ffffff",
          radiusPx: 20,
          hardness: 0.6,
          opacity: 1,
          points: [{ x: 240, y: 210 }],
        },
      ],
    };

    const textLayer: LayerDto_Serialize = {
      id: "layer_title_text",
      name: "サムネイル見出し",
      kind: "text",
      visible: true,
      opacity: 0.95,
      blendMode: "normal",
      sourcePath: null,
      adjustment: baseProject.masterAdjustment,
      locked: false,
      textSpec: {
        ...DEFAULT_TEXT_SPEC,
        text: "東京ナイト撮影",
        colorHex: "#F5C451",
      },
    };

    const shapeLayer: LayerDto_Serialize = {
      id: "layer_badge_shape",
      name: "アクセント枠",
      kind: "solid_fill",
      visible: true,
      opacity: 0.85,
      blendMode: "overlay",
      sourcePath: null,
      adjustment: baseProject.masterAdjustment,
      locked: false,
      shapeSpec: {
        ...DEFAULT_SHAPE_SPEC,
        kind: "rounded_rect",
        fillHex: "#38ADC4",
        strokeHex: "#FFFFFF",
      },
    };

    const adjustmentLayer: LayerDto_Serialize = {
      id: "layer_grade_adj",
      name: "シネマ LUT 調整",
      kind: "adjustment",
      visible: true,
      opacity: 1,
      blendMode: "screen",
      sourcePath: null,
      adjustment: baseProject.masterAdjustment,
      locked: false,
    };

    const richProject: ProjectSnapshotDto_Serialize = {
      ...baseProject,
      layers: [imageLayer, textLayer, shapeLayer, adjustmentLayer],
    };

    // 種類分類・カラーチップ・サムネイル解決
    expect(LAYER_FILTER_OPTIONS.map((opt) => opt.label)).toEqual([
      "すべて",
      "画像",
      "テキスト",
      "シェイプ",
      "調整",
    ]);
    expect(classifyLayerFilterKind(imageLayer)).toBe("image");
    expect(classifyLayerFilterKind(textLayer)).toBe("text");
    expect(classifyLayerFilterKind(shapeLayer)).toBe("shape");
    expect(classifyLayerFilterKind(adjustmentLayer)).toBe("adjustment");

    expect(resolveLayerColorChipHex(shapeLayer)).toBe("#38ADC4");
    expect(resolveLayerColorChipHex(textLayer)).toBe("#F5C451");
    expect(resolveLayerColorChipHex(imageLayer)).toBeNull();

    // 検索フィルタ（レイヤー名・テキスト本文・ブレンドモード・種類フィルタ）
    const orderedTopFirst = richProject.layers.slice().reverse();
    expect(filterLayersForPanel(orderedTopFirst, "", "all")).toHaveLength(4);
    expect(filterLayersForPanel(orderedTopFirst, "", "image").map((l) => l.id)).toEqual([
      "layer_photo_hero",
    ]);
    expect(filterLayersForPanel(orderedTopFirst, "", "text").map((l) => l.id)).toEqual([
      "layer_title_text",
    ]);
    expect(filterLayersForPanel(orderedTopFirst, "", "shape").map((l) => l.id)).toEqual([
      "layer_badge_shape",
    ]);
    expect(filterLayersForPanel(orderedTopFirst, "", "adjustment").map((l) => l.id)).toEqual([
      "layer_grade_adj",
    ]);
    expect(filterLayersForPanel(orderedTopFirst, "東京ナイト", "all").map((l) => l.id)).toEqual([
      "layer_title_text",
    ]);
    expect(filterLayersForPanel(orderedTopFirst, "overlay", "all").map((l) => l.id)).toEqual([
      "layer_badge_shape",
    ]);

    // ブラシ・マスクストローク数集計（重複 ID 除外＋選択中レイヤーのローカル未同期ストローク合算）
    const strokeCounts = countLayerBrushAndMaskStrokes(
      imageLayer,
      [
        {
          id: "stroke_mask_1", // 既存と重複する ID は二重カウントしない
          mode: "mask_hide",
          colorHex: "#000000",
          radiusPx: 24,
          opacity: 1,
          hardness: 0.5,
          points: [{ x: 200, y: 200 }],
          clipSelection: null,
        },
        {
          id: "stroke_mask_local_3",
          mode: "mask_hide",
          colorHex: "#000000",
          radiusPx: 16,
          opacity: 1,
          hardness: 0.7,
          points: [{ x: 280, y: 240 }],
          clipSelection: null,
        },
      ],
      true,
    );
    expect(strokeCounts).toEqual({ paintCount: 2, maskCount: 3, totalCount: 5 });

    // LayersPanel 実描画：検索欄・5 種タブ・ミニサムネイル <img>・カラーチップ・M/B バッジ・fx バッジ
    const thumbMap = new Map<string, string>([
      ["/samples/night_portrait.jpg", "data:image/png;base64,iVBORw0KGgo="],
    ]);
    const studio = buildMockStudioController(richProject, {
      selectedLayerId: imageLayer.id,
      mediaThumbUrls: thumbMap,
    });
    expect(resolveLayerThumbnailUrl(imageLayer, studio)).toBe("data:image/png;base64,iVBORw0KGgo=");

    const fullHtml = renderToStaticMarkup(createElement(LayersPanel, { studio }));
    expect(fullHtml).toContain('data-testid="layers-filter-toggle-btn"');
    expect(fullHtml).not.toContain('data-testid="layers-filter-bar"');
    const expandedFilterHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio, initialFilterOpen: true }),
    );
    expect(expandedFilterHtml).toContain('data-testid="layers-filter-bar"');
    expect(expandedFilterHtml).toContain('aria-label="レイヤー検索"');
    expect(expandedFilterHtml).toContain('aria-label="レイヤー種類フィルタ"');
    for (const opt of LAYER_FILTER_OPTIONS) {
      expect(expandedFilterHtml).toContain(`data-layer-filter="${opt.id}"`);
      expect(expandedFilterHtml).toContain(opt.label);
    }
    expect(fullHtml).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(fullHtml).toContain('data-layer-color-chip="#38ADC4"');
    expect(fullHtml).toContain('data-layer-color-chip="#F5C451"');
    expect(fullHtml).toContain('data-layer-mask-badge="layer_photo_hero"');
    expect(fullHtml).toContain("M2");
    expect(fullHtml).toContain('data-layer-brush-badge="layer_photo_hero"');
    expect(fullHtml).toContain("B2");
    expect(fullHtml).toContain(">fx<");

    // フィルタ適用時の件数表示 (1/4) とヒットなし時のクリア導線
    const filteredHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio, initialKindFilter: "shape" }),
    );
    expect(filteredHtml).toContain("レイヤー (1/4)");
    expect(filteredHtml).toContain("アクセント枠");
    expect(filteredHtml).not.toContain("夜景ポートレート");

    const emptySearchHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio, initialSearchQuery: "存在しないレイヤー名" }),
    );
    expect(emptySearchHtml).toContain("レイヤー (0/4)");
    expect(emptySearchHtml).toContain("条件に一致するレイヤーがありません");
    expect(emptySearchHtml).toContain("フィルタをクリア");
  });
});
