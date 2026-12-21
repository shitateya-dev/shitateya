import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { RgbHistogram } from "../features/inspector/RgbHistogram";
import { LensPerspectivePanel } from "../features/photo/LensPerspectivePanel";
import {
  applyLensPerspectivePreset,
  createDefaultLensPerspectiveConfig,
  LENS_PERSPECTIVE_PRESETS,
} from "../features/photo/lensPerspectiveEngine";
import { MagicWandRefinePanel } from "../features/photo/MagicWandRefinePanel";
import {
  computeMagicWandMask,
  computeMaskCoverageStats,
  createDefaultMagicWandConfig,
  MAGIC_WAND_PRESETS,
  samplePixelHexAtNormalizedCoords,
} from "../features/photo/magicWandRefineEngine";
import {
  formatPhotoOptionBarToolTitle,
  formatPhotoStatusBarToolLabel,
  PhotoOptionBar,
} from "../features/photo/PhotoOptionBar";
import { handlePhotoToolBarKeyDown, PhotoToolBar } from "../features/photo/PhotoToolBar";
import {
  computeNormalizedCanvasSeedFromClient,
  PhotoViewport,
  shouldShowPhotoLayerTransformOverlay,
} from "../features/photo/PhotoViewport";
import {
  captureMagicWandPreviewSample,
  type PixelBufferLike,
} from "../features/photo/photoProRenderer";
import {
  type ExtendedPhotoToolId,
  getPhotoProState,
  photoProActions,
  resolveProjectMagicWand,
  resolveProjectMagicWandPreviewSample,
} from "../features/photo/photoProStore";
import { STUDIO_SHORTCUT_GROUPS } from "../features/recovery/recoveryStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

function buildMockStudioController(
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
    exportModalOpen: false,
    setExportModalOpen: () => {},
    busy: false,
    error: null,
    clearError: () => {},
    createNewProject: noopAsync,
    openProjectFromFile: noopAsync,
    saveProject: noopAsync,
    addImageFromFile: noopAsync,
    addImageViaDialog: noopAsync,
    importPsdFromFile: noopAsync,
    importPsdViaDialog: noopAsync,
    addLayerQuick: noopAsync,
    deleteLayer: noopAsync,
    setLayerVisibility: noopAsync,
    setLayerOpacity: noopAsync,
    setLayerBlendMode: noopAsync,
    reorderLayers: noopAsync,
    applyMasterAdjustment: noopAsync,
    applyColorWheels: noopAsync,
    applyCrop: noopAsync,
    addTimelineClip: noopAsync,
    moveTimelineClip: noopAsync,
    trimTimelineClip: noopAsync,
    splitTimelineClip: noopAsync,
    deleteTimelineClip: noopAsync,
    addSubtitleCue: noopAsync,
    setAudioGain: noopAsync,
    setMixPreset: noopAsync,
    applyTimelineColorGrade: noopAsync,
    applyTimelineColorWheels: noopAsync,
    addMediaTrack: noopAsync,
    toggleTrackMute: noopAsync,
    toggleTrackSolo: noopAsync,
    toggleTrackLock: noopAsync,
    rippleDeleteClip: noopAsync,
    addTimelineMarker: noopAsync,
    removeTimelineMarker: noopAsync,
    toggleTimelineMarker: noopAsync,
    clearTimelineMarkers: noopAsync,
    undo: noopAsync,
    redo: noopAsync,
    exportAsset: async () => null,
    ...overrides,
  } as unknown as StudioStateController;
}

/**
 * Generates a realistic 128x72 product photo RGBA buffer:
 * - Warm off-white studio backdrop (#F4F1EA)
 * - Centered vivid royal-blue subject rectangle (#2563EB = rgb(37, 99, 235))
 */
function createBlueSubjectPhotoRgba(width = 128, height = 72): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const x0 = Math.floor(width * 0.25);
  const x1 = Math.floor(width * 0.75);
  const y0 = Math.floor(height * 0.2);
  const y1 = Math.floor(height * 0.8);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (x >= x0 && x < x1 && y >= y0 && y < y1) {
        rgba[idx] = 37;
        rgba[idx + 1] = 99;
        rgba[idx + 2] = 235;
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = 244;
        rgba[idx + 1] = 241;
        rgba[idx + 2] = 234;
        rgba[idx + 3] = 255;
      }
    }
  }
  return rgba;
}

function createMockCanvasFactory(
  paintFn: (width: number, height: number) => Uint8ClampedArray,
): (width: number, height: number) => HTMLCanvasElement {
  return (width: number, height: number) => {
    const buf: PixelBufferLike = {
      width,
      height,
      data: paintFn(width, height),
    };
    const ctx = {
      fillStyle: "#000000",
      strokeStyle: "#000000",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "transparent",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      filter: "none",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      clearRect: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      clip: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      rect: () => {},
      ellipse: () => {},
      arc: () => {},
      fill: () => {},
      stroke: () => {},
      drawImage: () => {},
      fillText: () => {},
      strokeText: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      getImageData: () => buf,
      putImageData: (next: PixelBufferLike) => {
        if (next.data !== buf.data) {
          buf.data.set(next.data);
        }
      },
    };
    return {
      width,
      height,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;
  };
}

afterEach(() => {
  photoProActions.resetPhotoProState();
});

describe("Issue #233: Photo マジックワンド基準点指定・実画像プレビュー・Wツール・レンズ補正UI改善シナリオ", () => {
  it("シナリオ 1: 標準の選択ツールで基準点指定を有効化した状態、または専用マジックワンドツール (W) で写真上をクリックするとき、レイヤー移動オーバーレイに奪われず基準点座標・色・適用状態が即時更新される", async () => {
    const client = createBrowserStudioClient();
    const emptyProject = await client.createProject({
      name: "Photo_Empty_233",
      canvas: { width: 640, height: 360, fps: 30, backgroundHex: "#141518" },
    });

    // 1-A. 空プロジェクト（レイヤー0枚）では基準点指定ボタンが無効化され誤って指定中にならない
    const emptyStudio = buildMockStudioController(emptyProject);
    const emptyInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: emptyStudio, initialOpenSection: "magicWand" }),
    );
    expect(emptyInspectorHtml).toMatch(
      /disabled=""[^>]*data-testid="magic-wand-canvas-seed-pick-toggle"/,
    );
    expect(emptyInspectorHtml).not.toContain(
      'data-testid="magic-wand-canvas-seed-pick-active-badge"',
    );

    // 1-B. 実写真レイヤーを読み込んだ直後の標準選択ツール (V)
    const photoProject = await client.addLayer({
      projectId: emptyProject.id,
      name: "商品写真.png",
      kind: "image",
      sourcePath: "/samples/blue-subject.png",
    });
    const studio = buildMockStudioController(photoProject);

    // 通常の選択ツールではレイヤー移動オーバーレイが表示される
    expect(
      shouldShowPhotoLayerTransformOverlay({
        hasLayers: true,
        hasVisibleSelectedLayer: true,
        activeTool: "select",
        isSpacePanning: false,
        compareBefore: false,
        magicWandSeedPickActive: false,
      }),
    ).toBe(true);
    const normalViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(normalViewportHtml).toContain('data-testid="layer-transform-overlay"');

    // 1-C. 選択ツール (V) のまま基準点指定モードを ON にするとレイヤー移動オーバーレイが完全に非表示になり、クリック横取りが起きない
    photoProActions.toggleMagicWandSeedPickActive();
    expect(getPhotoProState().magicWandSeedPickActive).toBe(true);
    expect(
      shouldShowPhotoLayerTransformOverlay({
        hasLayers: true,
        hasVisibleSelectedLayer: true,
        activeTool: "select",
        isSpacePanning: false,
        compareBefore: false,
        magicWandSeedPickActive: true,
      }),
    ).toBe(false);

    const pickActiveViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(pickActiveViewportHtml).not.toContain('data-testid="layer-transform-overlay"');
    expect(pickActiveViewportHtml).toContain('data-magic-wand-seed-pick="true"');
    expect(pickActiveViewportHtml).toContain('data-testid="photo-magic-wand-seed-marker"');
    expect(pickActiveViewportHtml).toContain('data-testid="photo-magic-wand-seed-pick-banner"');

    // 写真上の青い被写体領域（中央付近）をクリックして基準点と色をサンプリング
    const photoRgba = createBlueSubjectPhotoRgba(128, 72);
    const seed = computeNormalizedCanvasSeedFromClient(420, 280, {
      left: 100,
      top: 100,
      width: 640,
      height: 360,
    });
    expect(seed).not.toBeNull();
    const sampledHex = samplePixelHexAtNormalizedCoords(
      photoRgba,
      128,
      72,
      seed?.seedX ?? 0.5,
      seed?.seedY ?? 0.5,
    );
    expect(sampledHex).toBe("#2563EB");

    photoProActions.pickMagicWandSeedFromCanvas(seed?.seedX ?? 0.5, seed?.seedY ?? 0.5, {
      targetColorHex: sampledHex,
      projectId: photoProject.id,
    });

    const updatedConfig = resolveProjectMagicWand(getPhotoProState(), photoProject.id);
    expect(updatedConfig.enabled).toBe(true);
    expect(updatedConfig.seedX).toBeCloseTo(0.5, 2);
    expect(updatedConfig.seedY).toBeCloseTo(0.5, 2);
    expect(updatedConfig.targetColorHex).toBe("#2563EB");
    expect(getPhotoProState().magicWandSeedPickActive).toBe(false);

    // 1-D. 左ツールバーに専用マジックワンドツール (W) が配置され、Wキーで即座に有効化されオプションバー・ステータスバー・ショートカット一覧へ反映される
    const toolBarHtml = renderToStaticMarkup(createElement(PhotoToolBar, { studio }));
    expect(toolBarHtml).toContain('data-photo-tool="magic_wand"');
    expect(toolBarHtml).toContain('data-tool-shortcut="W"');
    expect(toolBarHtml).toContain("マジックワンド");

    const selectedTools: ExtendedPhotoToolId[] = [];
    let prevented = false;
    const handledW = handlePhotoToolBarKeyDown(
      {
        key: "w",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        defaultPrevented: false,
        target: null,
        preventDefault: () => {
          prevented = true;
        },
      },
      studio,
      (tool) => {
        selectedTools.push(tool);
        photoProActions.setExtendedTool(tool === "magic_wand" ? "magic_wand" : null);
      },
    );
    expect(handledW).toBe(true);
    expect(prevented).toBe(true);
    expect(selectedTools).toEqual(["magic_wand"]);

    expect(formatPhotoOptionBarToolTitle("magic_wand")).toBe("マジックワンド (W)");
    expect(formatPhotoStatusBarToolLabel("magic_wand")).toBe("マジックワンド");

    const optionBarHtml = renderToStaticMarkup(createElement(PhotoOptionBar, { studio }));
    expect(optionBarHtml).toContain("マジックワンド (W)");
    expect(optionBarHtml).toContain('data-testid="magic-wand-option-controls"');

    // Wツール選択中もレイヤー移動オーバーレイは出ず、そのままクリックで基準点指定できる
    expect(
      shouldShowPhotoLayerTransformOverlay({
        hasLayers: true,
        hasVisibleSelectedLayer: true,
        activeTool: "magic_wand",
        isSpacePanning: false,
        compareBefore: false,
        magicWandSeedPickActive: false,
      }),
    ).toBe(false);
    const wandViewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(wandViewportHtml).not.toContain('data-testid="layer-transform-overlay"');
    expect(wandViewportHtml).toContain('data-magic-wand-seed-pick="true"');

    const photoShortcutGroup = STUDIO_SHORTCUT_GROUPS.find((g) => g.id === "photo");
    expect(
      photoShortcutGroup?.entries.some(
        (entry) => entry.keys.join("+") === "W" && entry.description.includes("マジックワンド"),
      ),
    ).toBe(true);
  });

  it("シナリオ 2: 実写真を読み込んだ状態では MagicWandRefinePanel が固定サンプルではなく実画像の RGBA バッファをプレビュー・選択率計算に使用し、未読込時のみ見本へフォールバックする", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Photo_RealPreview_233",
      canvas: { width: 640, height: 360, fps: 30, backgroundHex: "#141518" },
    });
    const photoProject = await client.addLayer({
      projectId: baseProject.id,
      name: "青い被写体.png",
      kind: "image",
      sourcePath: "/samples/blue-subject.png",
    });

    // 2-A. 640×360 実写真から 128×72 の縮小実ピクセルサンプルを取得しストアへ反映
    const sample = captureMagicWandPreviewSample(photoProject, new Map(), {
      activeLayerId: photoProject.layers[0]?.id ?? null,
      createCanvas: createMockCanvasFactory(createBlueSubjectPhotoRgba),
    });
    expect(sample).not.toBeNull();
    expect(sample?.width).toBe(128);
    expect(sample?.height).toBe(72);
    expect(sample?.projectId).toBe(photoProject.id);

    if (sample) {
      photoProActions.setMagicWandPreviewSample(sample);
    }
    expect(resolveProjectMagicWandPreviewSample(getPhotoProState(), photoProject.id)).toEqual(
      sample,
    );

    // 青い被写体中央 (0.5, 0.5) をシード指定
    photoProActions.pickMagicWandSeedFromCanvas(0.5, 0.5, {
      targetColorHex: "#2563EB",
      projectId: photoProject.id,
    });

    const activeCfg = resolveProjectMagicWand(getPhotoProState(), photoProject.id);
    const expectedMask = computeMagicWandMask(
      sample?.rgba ?? new Uint8ClampedArray(),
      sample?.width ?? 0,
      sample?.height ?? 0,
      activeCfg,
    );
    const expectedCoverage = computeMaskCoverageStats(expectedMask);
    // 青い被写体は幅50%×高さ60% = 30.0%（固定赤いドーナツの71.7%とは完全に異なる実画像選択率）
    expect(expectedCoverage.coveragePct).toBeCloseTo(30.0, 0);

    const studio = buildMockStudioController(photoProject);
    const liveInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "magicWand" }),
    );
    expect(liveInspectorHtml).toContain('data-preview-source="live-photo"');
    expect(liveInspectorHtml).toContain("実画像連動 (128×72)");
    expect(liveInspectorHtml).not.toContain("スタジオサンプル");
    expect(liveInspectorHtml).toContain("#2563EB");
    expect(liveInspectorHtml).toContain(`選択率 ${expectedCoverage.coveragePct.toFixed(1)}%`);

    // 画面幅が狭くても見切れないボタン・プリセット・単一リセット・折りたたみ詳細セクション
    expect(liveInspectorHtml).toContain("写真クリックで基準点を指定");
    expect(liveInspectorHtml).toContain('data-testid="magic-wand-advanced-details"');
    expect(liveInspectorHtml).toContain('data-testid="magic-wand-reset-button"');
    expect(liveInspectorHtml).not.toContain('data-testid="photo-magic-wand-reset-btn"');
    for (const preset of MAGIC_WAND_PRESETS) {
      expect(preset.label.length).toBeLessThanOrEqual(8);
    }

    // 2-B. 実画像サンプルが無いときだけクリーンな見本プレビューへフォールバックする
    const fallbackHtml = renderToStaticMarkup(
      createElement(MagicWandRefinePanel, {
        config: createDefaultMagicWandConfig(),
        hasLayers: false,
        onToggleCanvasSeedPick: () => {},
        onChange: () => {},
      }),
    );
    expect(fallbackHtml).toContain('data-preview-source="placeholder"');
    expect(fallbackHtml).toContain("画像未読込（見本）");
    expect(fallbackHtml).toMatch(
      /disabled=""[^>]*data-testid="magic-wand-canvas-seed-pick-toggle"/,
    );
  });

  it("シナリオ 3: LensPerspectivePanel はリセット操作が1つに統一され、見切れない簡潔な日本語プリセット名と専門英語略語ゼロのコンパクト表示になっている", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Photo_Lens_233",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const studio = buildMockStudioController(project);

    // 3-A. PhotoInspector 経由のレンズ・遠近セクション全体を検証
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "lensPerspective" }),
    );
    const lensSectionMatch = inspectorHtml.match(
      /data-testid="photo-inspector-lens-perspective-section"[\s\S]*?data-testid="photo-inspector-transform-section"/,
    );
    const lensSectionHtml = lensSectionMatch?.[0] ?? inspectorHtml;

    // リセット操作は単一の lens-perspective-reset-button のみ（ヘッダー初期化・プリセットリセット・四角形初期化の重複なし）
    expect(lensSectionHtml).toContain('data-testid="lens-perspective-reset-button"');
    expect(lensSectionHtml).not.toContain('data-testid="photo-lens-perspective-reset-btn"');
    expect(lensSectionHtml).not.toContain('data-lens-preset="reset"');
    expect(lensSectionHtml).not.toContain('data-testid="lens-corner-pin-reset-quad"');
    const resetLabelMatches = lensSectionHtml.match(/リセット|初期化/g) ?? [];
    // aria-label / title / ボタン表示以外の余計なリセットボタンが増えていないこと
    expect(lensSectionHtml.match(/data-testid="[^"]*reset[^"]*"/g)).toEqual([
      'data-testid="lens-perspective-reset-button"',
    ]);
    expect(resetLabelMatches.length).toBeGreaterThan(0);

    // プリセット名が 270px 幅でも見切れない簡潔な日本語になっている
    expect(LENS_PERSPECTIVE_PRESETS.map((p) => p.label)).toEqual([
      "広角樽型補正",
      "建物あおり補正",
      "斜めモックアップ",
    ]);
    for (const preset of LENS_PERSPECTIVE_PRESETS) {
      expect(lensSectionHtml).toContain(preset.label);
      expect(preset.label.length).toBeLessThanOrEqual(8);
    }
    expect(lensSectionHtml).not.toContain("斜めモックアップはめ込み");
    expect(lensSectionHtml).not.toContain("建物あおり補正（垂直）");

    // 生の専門英語・四隅英語略語が一切露出していない
    expect(lensSectionHtml).not.toContain("Brown-Conrady");
    expect(lensSectionHtml).not.toContain("TL-BR");
    expect(lensSectionHtml).not.toMatch(/>\s*(TL|TR|BL|BR)\s*</);
    expect(lensSectionHtml).toContain("レンズ歪み補正");
    expect(lensSectionHtml).toContain("四隅の位置合わせ（左上〜右下）");
    expect(lensSectionHtml).toContain("左上");
    expect(lensSectionHtml).toContain("右上");
    expect(lensSectionHtml).toContain("左下");
    expect(lensSectionHtml).toContain("右下");

    // 3-B. 高度な色収差・四隅パネルは折りたたみ <details> に収まり、プリセット適用時のみ必要箇所が開く
    const standaloneDefaultHtml = renderToStaticMarkup(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1280,
        canvasHeight: 720,
        config: createDefaultLensPerspectiveConfig(),
        onChange: () => {},
      }),
    );
    expect(standaloneDefaultHtml).toContain('data-testid="lens-chromatic-aberration-details"');
    expect(standaloneDefaultHtml).toContain('data-testid="lens-corner-pin-details"');
    expect(standaloneDefaultHtml).not.toContain('open="" data-testid="lens-corner-pin-details"');

    const standaloneMockupHtml = renderToStaticMarkup(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1280,
        canvasHeight: 720,
        config: applyLensPerspectivePreset("angled-mockup-pin"),
        onChange: () => {},
      }),
    );
    expect(standaloneMockupHtml).toContain('open="" data-testid="lens-corner-pin-details"');

    // 3-C. ノートPC (1280×720) 向けに RgbHistogram は折りたたみ表示でき、インスペクタ縦領域を圧迫しない
    const collapsedHistHtml = renderToStaticMarkup(
      createElement(RgbHistogram, {
        histogram: null,
        compact: true,
        collapsible: true,
        defaultCollapsed: true,
      }),
    );
    expect(collapsedHistHtml).toContain('data-collapsed="true"');
    expect(collapsedHistHtml).toContain('data-testid="rgb-histogram-collapse-toggle"');
    expect(collapsedHistHtml).not.toContain("<canvas");
  });
});
