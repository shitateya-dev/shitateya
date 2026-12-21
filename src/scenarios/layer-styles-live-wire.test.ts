import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { LayersPanel } from "../features/layers/LayersPanel";
import {
  applyLayerStylesToRgbaBuffer,
  countEnabledLayerStyles,
  hasActiveLayerStyles,
} from "../features/photo/layerStylesEngine";
import {
  applyLayerStylesToImageData,
  type PixelBufferLike,
  renderPhotoProToCanvas,
} from "../features/photo/photoProRenderer";
import {
  countEnabledStylesForLayer,
  getPhotoProState,
  hasActiveStyleForLayer,
  photoProActions,
  resolveLayerStyle,
} from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

/**
 * Transparent canvas with an opaque centered cutout sprite so outside stroke,
 * drop shadow, and outer glow produce measurable pixels in the surrounding alpha.
 */
function createCutoutTestBuffer(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  const x0 = Math.floor(width * 0.28);
  const x1 = Math.floor(width * 0.72);
  const y0 = Math.floor(height * 0.28);
  const y1 = Math.floor(height * 0.72);
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const idx = (y * width + x) * 4;
      data[idx] = 210;
      data[idx + 1] = 175;
      data[idx + 2] = 95;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function readPixel(
  rgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const idx = (y * width + x) * 4;
  return [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]];
}

function countChangedPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      changed += 1;
    }
  }
  return changed;
}

function createMockCanvasFromBuffer(buf: PixelBufferLike): HTMLCanvasElement {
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
    width: buf.width,
    height: buf.height,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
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
}

function assertToggleExpandedState(html: string, testId: string, expected: boolean): void {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`data-testid="${escaped}"[^>]*aria-expanded="${String(expected)}"`);
  expect(html).toMatch(pattern);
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
      version: "0.0.10",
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

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function installMockLocalStorage(): Storage {
  const mem = createMemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: mem,
    configurable: true,
    writable: true,
  });
  return mem;
}

function restoreLocalStorage(): void {
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  restoreLocalStorage();
});

describe("Issue #174 第2弾: Photo レイヤースタイル (fx) のストア永続化・キャンバス実描画・インスペクタ＆レイヤー一覧ライブ配線シナリオ", () => {
  it("シナリオ 1: レイヤー A へ YouTube Punch Title プリセットを適用すると photoProStore が永続更新され、PhotoInspector・LayersPanel の fx バッジ・photoProRenderer 出力画素へ連動する", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "YouTube_Thumbnail_FX_Live",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const withLayerA = await client.addLayer({
      projectId: baseProject.id,
      name: "メイン見出しタイトル",
      kind: "text",
      sourcePath: null,
    });
    const project = await client.addLayer({
      projectId: withLayerA.id,
      name: "サブタイトル文字",
      kind: "text",
      sourcePath: null,
    });
    const layerA = project.layers.find((l) => l.name === "メイン見出しタイトル");
    const layerB = project.layers.find((l) => l.name === "サブタイトル文字");
    expect(layerA).toBeDefined();
    expect(layerB).toBeDefined();
    if (!layerA || !layerB) return;

    const studioLayerA = buildMockStudioController(project, { selectedLayerId: layerA.id });
    const source = createCutoutTestBuffer(48, 48);

    const renderLayerBuffer = (options?: {
      activeLayerId?: string | null;
      bypassAdjustment?: boolean;
      isTauriMode?: boolean;
    }) => {
      const buf: PixelBufferLike = {
        width: source.width,
        height: source.height,
        data: new Uint8ClampedArray(source.data),
      };
      const fakePreviewImg = options?.isTauriMode
        ? ({
            complete: true,
            naturalWidth: 1280,
            naturalHeight: 720,
          } as unknown as HTMLImageElement)
        : null;
      const hist = renderPhotoProToCanvas(createMockCanvasFromBuffer(buf), project, new Map(), {
        bypassAdjustment: options?.bypassAdjustment ?? false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
        activeLayerId: options?.activeLayerId,
        isTauriMode: options?.isTauriMode ?? false,
        tauriPreviewImage: fakePreviewImg,
      });
      return { buf, hist };
    };

    // 1. 初期状態：PhotoInspector に「fx スタイル」ピルと折りたたみセクションがあり、LayersPanel に fx バッジは未表示
    const initialInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: studioLayerA }),
    );
    expect(initialInspectorHtml).toContain('data-inspector-pill="layerStyles"');
    expect(initialInspectorHtml).toContain(">fx スタイル<");
    expect(initialInspectorHtml).toContain('data-testid="photo-inspector-layer-styles-section"');
    assertToggleExpandedState(initialInspectorHtml, "photo-grade-toggle", true);
    assertToggleExpandedState(initialInspectorHtml, "photo-layer-styles-toggle", false);
    expect(initialInspectorHtml).not.toContain('data-testid="photo-layer-styles-modified-dot"');

    const initialLayersHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio: studioLayerA }),
    );
    expect(initialLayersHtml).not.toContain(`data-layer-fx-badge="${layerA.id}"`);
    expect(initialLayersHtml).not.toContain(`data-layer-fx-badge="${layerB.id}"`);

    const { buf: baselineBuf, hist: baselineHist } = renderLayerBuffer({
      activeLayerId: layerA.id,
    });
    expect(baselineHist).not.toBeNull();
    const baselinePixels = new Uint8ClampedArray(baselineBuf.data);
    expect(baselinePixels).toEqual(source.data);

    // 2. レイヤー A へ YouTube Punch Title プリセットを適用
    const appliedA = photoProActions.applyLayerStylePresetToLayer(layerA.id, "youtube-punch-title");
    expect(appliedA.enabled).toBe(true);
    expect(appliedA.stroke.enabled).toBe(true);
    expect(appliedA.dropShadow.enabled).toBe(true);
    expect(countEnabledLayerStyles(appliedA)).toBe(2);
    expect(hasActiveStyleForLayer(getPhotoProState(), layerA.id)).toBe(true);
    expect(hasActiveStyleForLayer(getPhotoProState(), layerB.id)).toBe(false);
    expect(countEnabledStylesForLayer(getPhotoProState(), layerA.id)).toBe(2);
    expect(countEnabledStylesForLayer(getPhotoProState(), layerB.id)).toBe(0);

    // 3. PhotoInspector のスタイルセクションへプリセット適用・件数・変更ドットが即時反映される
    const activeInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: studioLayerA,
        initialOpenSection: "layerStyles",
      }),
    );
    assertToggleExpandedState(activeInspectorHtml, "photo-layer-styles-toggle", true);
    expect(activeInspectorHtml).toContain('data-testid="layer-styles-panel"');
    expect(activeInspectorHtml).toContain('data-testid="photo-layer-styles-modified-dot"');
    expect(activeInspectorHtml).toContain('data-testid="photo-layer-styles-badge"');
    expect(activeInspectorHtml).toContain(">2/6<");
    expect(activeInspectorHtml).toContain("メイン見出しタイトル");
    expect(activeInspectorHtml).toContain("YouTube サムネ強縁取り＋影");
    expect(activeInspectorHtml).toContain("fx 有効");

    // 4. LayersPanel にレイヤー A のみ fx バッジが表示され、未適用のレイヤー B には出ない
    const styledLayersHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio: studioLayerA }),
    );
    expect(styledLayersHtml).toContain(`data-layer-fx-badge="${layerA.id}"`);
    expect(styledLayersHtml).toContain('data-layer-fx-count="2"');
    expect(styledLayersHtml).toContain(`data-layer-has-styles="true"`);
    expect(styledLayersHtml).toContain(">fx<");
    expect(styledLayersHtml).not.toContain(`data-layer-fx-badge="${layerB.id}"`);

    // 5. photoProRenderer がレイヤー A の実スタイル画素（外側白縁取り＋右下黒影）を生成する
    const { buf: styledBuf, hist: styledHist } = renderLayerBuffer({ activeLayerId: layerA.id });
    const expectedStyled = applyLayerStylesToRgbaBuffer(
      baselinePixels,
      source.width,
      source.height,
      appliedA,
    );
    expect(styledBuf.data).toEqual(expectedStyled);
    expect(countChangedPixels(baselinePixels, styledBuf.data)).toBeGreaterThan(250);
    expect(styledHist?.meanRgb).not.toEqual(baselineHist?.meanRgb);

    // 外側白縁取り（切り抜き矩形のすぐ外側）が真っ白で不透明になり、右下領域にドロップシャドウが出る
    const strokePx = readPixel(styledBuf.data, source.width, 10, 24);
    expect(strokePx[0]).toBeGreaterThan(235);
    expect(strokePx[1]).toBeGreaterThan(235);
    expect(strokePx[2]).toBeGreaterThan(235);
    expect(strokePx[3]).toBeGreaterThan(200);

    const farShadowPx = readPixel(styledBuf.data, source.width, 41, 41);
    expect(farShadowPx[3]).toBeGreaterThan(20);
    expect(farShadowPx[0]).toBeLessThan(20);

    // Tauri プレビュー合成経路でも同一スタイル画素が適用される
    const { buf: tauriBuf } = renderLayerBuffer({ activeLayerId: layerA.id, isTauriMode: true });
    expect(tauriBuf.data).toEqual(expectedStyled);

    // 前後比較 (bypassAdjustment: true) では Before 側にスタイルを掛けず元画素を維持する
    const { buf: beforeCompareBuf } = renderLayerBuffer({
      activeLayerId: layerA.id,
      bypassAdjustment: true,
    });
    expect(beforeCompareBuf.data).toEqual(baselinePixels);

    // 6. localStorage へ永続化され、再ハイドレーション後もレイヤー A の設定が完全復元される
    expect(storage.getItem("shitateya.photo.layerStyles.v1")).not.toBeNull();
    photoProActions.resetPhotoProState({ clearStorage: false });
    expect(hasActiveStyleForLayer(getPhotoProState(), layerA.id)).toBe(false);
    photoProActions.hydrateLayerStylesFromStorage();
    expect(resolveLayerStyle(getPhotoProState(), layerA.id)).toEqual(appliedA);
    expect(hasActiveStyleForLayer(getPhotoProState(), layerA.id)).toBe(true);

    // initialLayerStylesOpen=false 指定時は LayerStylesPanel を未マウントのまま折りたたむ
    const unmountedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: studioLayerA, initialLayerStylesOpen: false }),
    );
    assertToggleExpandedState(unmountedHtml, "photo-layer-styles-toggle", false);
    expect(unmountedHtml).not.toContain('data-testid="layer-styles-panel"');
  });

  it("シナリオ 2: レイヤー A のスタイルをコピーしてレイヤー B へ貼付すると独立して全設定が複製され、無効化またはリセットで元画素が 1 バイト単位で復元される", async () => {
    installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Copy_Paste_Layer_Styles_Live",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const withLayerA = await client.addLayer({
      projectId: baseProject.id,
      name: "見出しA",
      kind: "text",
      sourcePath: null,
    });
    const project = await client.addLayer({
      projectId: withLayerA.id,
      name: "見出しB",
      kind: "text",
      sourcePath: null,
    });
    const layerA = project.layers.find((l) => l.name === "見出しA");
    const layerB = project.layers.find((l) => l.name === "見出しB");
    expect(layerA).toBeDefined();
    expect(layerB).toBeDefined();
    if (!layerA || !layerB) return;

    const studioLayerB = buildMockStudioController(project, { selectedLayerId: layerB.id });
    const source = createCutoutTestBuffer(48, 48);
    const baselinePixels = new Uint8ClampedArray(source.data);

    const renderForLayer = (layerId: string) => {
      const buf: PixelBufferLike = {
        width: source.width,
        height: source.height,
        data: new Uint8ClampedArray(baselinePixels),
      };
      renderPhotoProToCanvas(createMockCanvasFromBuffer(buf), project, new Map(), {
        bypassAdjustment: false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
        activeLayerId: layerId,
      });
      return buf;
    };

    // 1. コピー前はレイヤー B の貼付ボタンが無効
    const beforeCopyHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: studioLayerB,
        initialOpenSection: "layerStyles",
      }),
    );
    expect(beforeCopyHtml).toMatch(/disabled=""[^>]*data-testid="layer-styles-paste-button"/);

    // 2. レイヤー A へプリセット＋外側光彩＋カスタム縁取りを設定してコピー
    photoProActions.applyLayerStylePresetToLayer(layerA.id, "youtube-punch-title");
    photoProActions.toggleLayerStyleEffectForLayer(layerA.id, "outerGlow", true);
    const styledA = photoProActions.updateLayerStyleEffectForLayer(layerA.id, "stroke", {
      sizePx: 8,
      colorHex: "#ffdd00",
    });
    expect(countEnabledLayerStyles(styledA)).toBe(3);

    const copied = photoProActions.copyLayerStyle(layerA.id);
    expect(copied).toEqual(styledA);
    expect(getPhotoProState().copiedLayerStyle).toEqual(styledA);

    // コピー後はレイヤー B の貼付ボタンが有効化される
    const afterCopyHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: studioLayerB,
        initialOpenSection: "layerStyles",
      }),
    );
    expect(afterCopyHtml).not.toMatch(/disabled=""[^>]*data-testid="layer-styles-paste-button"/);

    // 3. レイヤー B へスタイルをペースト
    const pastedB = photoProActions.pasteLayerStyle(layerB.id);
    expect(pastedB).toEqual(styledA);
    expect(resolveLayerStyle(getPhotoProState(), layerB.id)).toEqual(styledA);

    // LayersPanel の両レイヤーに fx バッジ（3 件）が表示される
    const bothStyledLayersHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio: studioLayerB }),
    );
    expect(bothStyledLayersHtml).toContain(`data-layer-fx-badge="${layerA.id}"`);
    expect(bothStyledLayersHtml).toContain(`data-layer-fx-badge="${layerB.id}"`);

    // 4. レイヤー A を後から書き換えても、貼付済みのレイヤー B とクリップボードは独立して保たれる
    photoProActions.updateLayerStyleEffectForLayer(layerA.id, "stroke", {
      sizePx: 2,
      colorHex: "#112233",
    });
    photoProActions.toggleLayerStyleEffectForLayer(layerA.id, "outerGlow", false);
    const layerBConfigAfterMutatingA = resolveLayerStyle(getPhotoProState(), layerB.id);
    expect(layerBConfigAfterMutatingA.stroke.sizePx).toBe(8);
    expect(layerBConfigAfterMutatingA.stroke.colorHex).toBe("#ffdd00");
    expect(layerBConfigAfterMutatingA.outerGlow.enabled).toBe(true);
    expect(getPhotoProState().copiedLayerStyle?.stroke.colorHex).toBe("#ffdd00");

    // photoProRenderer でもレイヤー B へ貼付したスタイルが実画素として描画される
    const styledLayerBBuf = renderForLayer(layerB.id);
    expect(styledLayerBBuf.data).toEqual(
      applyLayerStylesToRgbaBuffer(baselinePixels, source.width, source.height, styledA),
    );
    expect(countChangedPixels(baselinePixels, styledLayerBBuf.data)).toBeGreaterThan(300);

    // 5. レイヤー B のマスター fx を無効化すると設定を保持したまま元画素が 1 バイト単位で復元される
    const disabledB = photoProActions.toggleLayerStyleMasterForLayer(layerB.id, false);
    expect(disabledB.enabled).toBe(false);
    expect(countEnabledLayerStyles(disabledB)).toBe(3);
    expect(hasActiveLayerStyles(disabledB)).toBe(false);

    const disabledInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: studioLayerB,
        initialOpenSection: "layerStyles",
      }),
    );
    expect(disabledInspectorHtml).not.toContain('data-testid="photo-layer-styles-modified-dot"');
    expect(disabledInspectorHtml).toContain("バイパス");
    expect(disabledInspectorHtml).toContain('data-testid="layer-styles-bypass-banner"');

    const disabledLayersHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio: studioLayerB }),
    );
    expect(disabledLayersHtml).toContain(`data-layer-fx-badge="${layerA.id}"`);
    expect(disabledLayersHtml).not.toContain(`data-layer-fx-badge="${layerB.id}"`);

    const disabledRenderBuf = renderForLayer(layerB.id);
    expect(disabledRenderBuf.data).toEqual(baselinePixels);

    // applyLayerStylesToImageData 単体でも無効化時は 1 バイト単位で元画素を維持する
    const directDisabledBuf: PixelBufferLike = {
      width: source.width,
      height: source.height,
      data: new Uint8ClampedArray(baselinePixels),
    };
    applyLayerStylesToImageData(directDisabledBuf, disabledB);
    expect(directDisabledBuf.data).toEqual(baselinePixels);

    // 6. マスター fx を再有効化すると即座にスタイル描画が復帰し、リセットで初期状態＆元画素 1 バイト一致へ戻る
    photoProActions.toggleLayerStyleMasterForLayer(layerB.id, true);
    const reenabledRenderBuf = renderForLayer(layerB.id);
    expect(reenabledRenderBuf.data).toEqual(styledLayerBBuf.data);

    const resetB = photoProActions.resetLayerStyle(layerB.id);
    expect(countEnabledLayerStyles(resetB)).toBe(0);
    expect(hasActiveStyleForLayer(getPhotoProState(), layerB.id)).toBe(false);

    const resetLayersHtml = renderToStaticMarkup(
      createElement(LayersPanel, { studio: studioLayerB }),
    );
    expect(resetLayersHtml).not.toContain(`data-layer-fx-badge="${layerB.id}"`);

    const resetRenderBuf = renderForLayer(layerB.id);
    expect(resetRenderBuf.data).toEqual(baselinePixels);
  });
});
