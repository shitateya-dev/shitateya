import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { BlendIfPanel } from "../features/photo/BlendIfPanel";
import {
  applyBlendIfPreset,
  applyBlendIfToRgba,
  BLEND_IF_CHANNELS,
  BLEND_IF_PRESETS,
  type BlendIfConfig,
  compositeBlendIfOverUnderlying,
  createDefaultBlendIfConfig,
  detectActiveBlendIfPreset,
  evaluateBlendIfAlpha,
  hasActiveBlendIf,
  normalizeBlendIfConfig,
  sampleBlendIfChannelValue,
  updateBlendIfRangeStop,
} from "../features/photo/blendIfEngine";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  hasActiveBlendIfForLayer,
  photoProActions,
  resolveLayerBlendIf,
} from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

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

let originalLocalStorageDescriptor: PropertyDescriptor | undefined;

function installMockLocalStorage(): Storage {
  if (!originalLocalStorageDescriptor) {
    originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  }
  const storage = createMemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  return storage;
}

function restoreLocalStorage(): void {
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorageDescriptor);
    originalLocalStorageDescriptor = undefined;
  }
}

function parseColorCss(color: string): [number, number, number, number] {
  const trimmed = color.trim();
  const hex = trimmed.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const raw = hex[1];
    return [
      Number.parseInt(raw.slice(0, 2), 16),
      Number.parseInt(raw.slice(2, 4), 16),
      Number.parseInt(raw.slice(4, 6), 16),
      255,
    ];
  }
  return [20, 21, 24, 255];
}

interface MockCanvasWithBuffer {
  canvas: HTMLCanvasElement;
  buffer: PixelBufferLike;
}

/**
 * Real pixel-backed 2D mock canvas supporting fillRect, drawImage (with source-over alpha
 * blending from other pixel-backed canvases or custom mock images), getImageData, and putImageData.
 */
function createPixelBackedCanvas(width: number, height: number): MockCanvasWithBuffer {
  const buffer: PixelBufferLike = {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };

  let fillStyle = "#000000";
  let globalAlpha = 1;
  const stateStack: Array<{ fillStyle: string; globalAlpha: number }> = [];

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    globalCompositeOperation: "source-over",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    save: () => {
      stateStack.push({ fillStyle, globalAlpha });
    },
    restore: () => {
      const prev = stateStack.pop();
      if (prev) {
        fillStyle = prev.fillStyle;
        globalAlpha = prev.globalAlpha;
      }
    },
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    rect: () => {},
    ellipse: () => {},
    arc: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    strokeRect: () => {},
    fillText: () => {},
    strokeText: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    clearRect: () => {
      buffer.data.fill(0);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      const [sr, sg, sb, saRaw] = parseColorCss(fillStyle);
      const sa = (saRaw / 255) * Math.max(0, Math.min(1, globalAlpha));
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const i = (py * width + px) * 4;
          const da = buffer.data[i + 3] / 255;
          const outA = sa + da * (1 - sa);
          if (outA <= 0) continue;
          buffer.data[i] = Math.round((sr * sa + buffer.data[i] * da * (1 - sa)) / outA);
          buffer.data[i + 1] = Math.round((sg * sa + buffer.data[i + 1] * da * (1 - sa)) / outA);
          buffer.data[i + 2] = Math.round((sb * sa + buffer.data[i + 2] * da * (1 - sa)) / outA);
          buffer.data[i + 3] = Math.round(outA * 255);
        }
      }
    },
    drawImage: (source: unknown) => {
      const src = source as { __pixelBuffer?: PixelBufferLike };
      const srcBuf = src?.__pixelBuffer;
      if (!srcBuf) return;
      const copyW = Math.min(width, srcBuf.width);
      const copyH = Math.min(height, srcBuf.height);
      const opacity = Math.max(0, Math.min(1, globalAlpha));
      for (let py = 0; py < copyH; py += 1) {
        for (let px = 0; px < copyW; px += 1) {
          const si = (py * srcBuf.width + px) * 4;
          const di = (py * width + px) * 4;
          const sa = (srcBuf.data[si + 3] / 255) * opacity;
          if (sa <= 0) continue;
          const da = buffer.data[di + 3] / 255;
          const outA = sa + da * (1 - sa);
          if (outA <= 0) continue;
          const invSa = 1 - sa;
          buffer.data[di] = Math.round(
            (srcBuf.data[si] * sa + buffer.data[di] * da * invSa) / outA,
          );
          buffer.data[di + 1] = Math.round(
            (srcBuf.data[si + 1] * sa + buffer.data[di + 1] * da * invSa) / outA,
          );
          buffer.data[di + 2] = Math.round(
            (srcBuf.data[si + 2] * sa + buffer.data[di + 2] * da * invSa) / outA,
          );
          buffer.data[di + 3] = Math.round(outA * 255);
        }
      }
    },
    getImageData: () => ({
      width: buffer.width,
      height: buffer.height,
      data: new Uint8ClampedArray(buffer.data),
    }),
    putImageData: (imgData: PixelBufferLike) => {
      buffer.data.set(imgData.data);
    },
  };

  const canvas = {
    width,
    height,
    __pixelBuffer: buffer,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;

  return { canvas, buffer };
}

function createMockImageFromBuffer(buf: PixelBufferLike): HTMLImageElement {
  return {
    complete: true,
    naturalWidth: buf.width,
    naturalHeight: buf.height,
    __pixelBuffer: buf,
  } as unknown as HTMLImageElement;
}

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

afterEach(() => {
  photoProActions.resetPhotoProState();
  restoreLocalStorage();
});

describe("Issue #273: Photo Studio 輝度ブレンド条件（Blend-If）シナリオ", () => {
  it("シナリオ 1: 暗部抜き（光・炎・煙重ね）プリセットで暗部 L=10 が完全透過、フェザー中央 L=45 が半透過 ~0.5、明部 L=240 が完全不透明になり、無効・既定時はゼロコスト即時返却される", () => {
    const glowPreset = applyBlendIfPreset("remove_dark_glow");
    expect(glowPreset.enabled).toBe(true);
    expect(glowPreset.channel).toBe("gray");
    expect(glowPreset.thisLayer).toEqual({
      blackClip: 15,
      blackFeather: 75,
      whiteFeather: 255,
      whiteClip: 255,
    });
    expect(detectActiveBlendIfPreset(glowPreset)).toBe("remove_dark_glow");

    const neutralUnderlying = [128, 128, 128, 255] as const;
    const darkPixel = [10, 10, 10, 255] as const;
    const midFeatherPixel = [45, 45, 45, 255] as const;
    const brightPixel = [240, 240, 240, 255] as const;

    expect(evaluateBlendIfAlpha(darkPixel, neutralUnderlying, glowPreset)).toBe(0);
    expect(evaluateBlendIfAlpha(midFeatherPixel, neutralUnderlying, glowPreset)).toBeCloseTo(
      0.5,
      5,
    );
    expect(evaluateBlendIfAlpha(brightPixel, neutralUnderlying, glowPreset)).toBe(1);

    // Rec.709 輝度係数 (0.2126 R + 0.7152 G + 0.0722 B) と RGB チャンネル切替の検証
    expect(sampleBlendIfChannelValue(200, 100, 50, "gray")).toBeCloseTo(
      0.2126 * 200 + 0.7152 * 100 + 0.0722 * 50,
      4,
    );
    expect(sampleBlendIfChannelValue(200, 100, 50, "red")).toBe(200);
    expect(sampleBlendIfChannelValue(200, 100, 50, "green")).toBe(100);
    expect(sampleBlendIfChannelValue(200, 100, 50, "blue")).toBe(50);

    // 3 画素バッファへの適用（暗部 0、中間 ~128、明部 255）
    const thisBuf = new Uint8ClampedArray([10, 10, 10, 255, 45, 45, 45, 255, 240, 240, 240, 255]);
    const underBuf = new Uint8ClampedArray([
      128, 128, 128, 255, 128, 128, 128, 255, 128, 128, 128, 255,
    ]);
    const masked = applyBlendIfToRgba(thisBuf, underBuf, 3, 1, glowPreset);
    expect(masked[3]).toBe(0);
    expect(masked[7]).toBeGreaterThanOrEqual(127);
    expect(masked[7]).toBeLessThanOrEqual(128);
    expect(masked[11]).toBe(255);

    // 無効または既定範囲 (0,0,255,255) はアロケーション無しで元バッファをそのまま返す
    const disabledConfig: BlendIfConfig = { ...glowPreset, enabled: false };
    expect(applyBlendIfToRgba(thisBuf, underBuf, 3, 1, disabledConfig)).toBe(thisBuf);
    const defaultConfig = createDefaultBlendIfConfig();
    expect(hasActiveBlendIf(defaultConfig)).toBe(false);
    expect(applyBlendIfToRgba(thisBuf, underBuf, 3, 1, { ...defaultConfig, enabled: true })).toBe(
      thisBuf,
    );

    // 単調性維持：黒フェザーや白切り抜きを動かしても blackClip <= blackFeather <= whiteFeather <= whiteClip
    const monotonic = updateBlendIfRangeStop(
      { blackClip: 20, blackFeather: 60, whiteFeather: 180, whiteClip: 220 },
      "blackClip",
      200,
    );
    expect(monotonic).toEqual({
      blackClip: 200,
      blackFeather: 200,
      whiteFeather: 200,
      whiteClip: 220,
    });
  });

  it("シナリオ 2: 下層の明部へなじませるプリセットで明るい下層画素 L=250 が透け（alpha=0）、暗い下層画素 L=40 では上層が不透明（alpha=1）に保たれる", () => {
    const highlightsPreset = applyBlendIfPreset("blend_into_highlights");
    expect(highlightsPreset.enabled).toBe(true);
    expect(highlightsPreset.underlyingLayer).toEqual({
      blackClip: 0,
      blackFeather: 0,
      whiteFeather: 170,
      whiteClip: 245,
    });

    const topLogoPixel = [220, 60, 40, 255] as const;
    const brightUnder = [250, 250, 250, 255] as const;
    const midFeatherUnder = [207.5, 207.5, 207.5, 255] as const;
    const darkUnder = [40, 40, 40, 255] as const;

    expect(evaluateBlendIfAlpha(topLogoPixel, brightUnder, highlightsPreset)).toBe(0);
    expect(evaluateBlendIfAlpha(topLogoPixel, midFeatherUnder, highlightsPreset)).toBeCloseTo(
      0.5,
      4,
    );
    expect(evaluateBlendIfAlpha(topLogoPixel, darkUnder, highlightsPreset)).toBe(1);

    // 下層の明部・暗部が並んだ実バッファ合成で明部側だけ下層が露出する
    const thisBuf = new Uint8ClampedArray([220, 60, 40, 255, 220, 60, 40, 255]);
    const underBuf = new Uint8ClampedArray([250, 250, 250, 255, 40, 40, 40, 255]);
    const composited = compositeBlendIfOverUnderlying(thisBuf, underBuf, 2, 1, highlightsPreset);
    // 左画素（下層 L=250）：上層が完全透過し下層の白がそのまま見える
    expect([composited[0], composited[1], composited[2]]).toEqual([250, 250, 250]);
    // 右画素（下層 L=40）：上層の赤ロゴがそのまま不透明で載る
    expect([composited[4], composited[5], composited[6]]).toEqual([220, 60, 40]);

    // 明部抜き・下層の暗部へなじませるプリセットも正しく動作する
    const shadowCut = applyBlendIfPreset("remove_bright_shadow");
    expect(evaluateBlendIfAlpha([245, 245, 245, 255], darkUnder, shadowCut)).toBe(0);
    expect(evaluateBlendIfAlpha([100, 100, 100, 255], darkUnder, shadowCut)).toBe(1);

    const intoShadows = applyBlendIfPreset("blend_into_shadows");
    expect(evaluateBlendIfAlpha(topLogoPixel, [5, 5, 5, 255], intoShadows)).toBe(0);
    expect(evaluateBlendIfAlpha(topLogoPixel, [180, 180, 180, 255], intoShadows)).toBe(1);

    // 不正データからの正規化も既存プロジェクトを壊さない
    expect(normalizeBlendIfConfig(null)).toEqual(createDefaultBlendIfConfig());
  });

  it("シナリオ 3: photoProStore がレイヤー・作品別に永続化し、photoProRenderer が実下層画素と合成し、PhotoInspector 内に純日本語・単一リセットの BlendIfPanel が表示される", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "BlendIf_Studio_273",
      canvas: { width: 4, height: 1, fps: 30, backgroundHex: "#141518" },
    });
    const withBg = await client.addLayer({
      projectId: baseProject.id,
      name: "背景写真",
      kind: "image",
      sourcePath: "/samples/bg-photo.png",
    });
    const project = await client.addLayer({
      projectId: withBg.id,
      name: "光エフェクト",
      kind: "image",
      sourcePath: "/samples/glow-overlay.png",
    });

    const bgLayer = project.layers.find((l) => l.name === "背景写真");
    const glowLayer = project.layers.find((l) => l.name === "光エフェクト");
    expect(bgLayer).toBeDefined();
    expect(glowLayer).toBeDefined();
    if (!bgLayer || !glowLayer) return;

    // 1. 永続化：レイヤー別に適用・保存し、再読込（reset + hydrate）後も完全復元される
    const applied = photoProActions.applyLayerBlendIfPreset(
      glowLayer.id,
      "blend_into_highlights",
      project.id,
    );
    expect(applied.enabled).toBe(true);
    expect(hasActiveBlendIfForLayer(getPhotoProState(), glowLayer.id, project.id)).toBe(true);
    expect(hasActiveBlendIfForLayer(getPhotoProState(), bgLayer.id, project.id)).toBe(false);
    expect(storage.getItem("shitateya.photo.blendIf.v1")).not.toBeNull();

    photoProActions.resetPhotoProState({ clearStorage: false });
    expect(hasActiveBlendIfForLayer(getPhotoProState(), glowLayer.id, project.id)).toBe(false);
    photoProActions.hydrateBlendIfFromStorage();
    expect(resolveLayerBlendIf(getPhotoProState(), glowLayer.id, project.id)).toEqual(applied);

    // 2. photoProRenderer の実画素2レイヤー合成：
    // 背景レイヤー：左2px は明部(250)、右2px は暗部(40)
    // 上層レイヤー：全4px 鮮やかな赤(220, 60, 40)
    const bgBuf: PixelBufferLike = {
      width: 4,
      height: 1,
      data: new Uint8ClampedArray([
        250, 250, 250, 255, 250, 250, 250, 255, 40, 40, 40, 255, 40, 40, 40, 255,
      ]),
    };
    const topBuf: PixelBufferLike = {
      width: 4,
      height: 1,
      data: new Uint8ClampedArray([
        220, 60, 40, 255, 220, 60, 40, 255, 220, 60, 40, 255, 220, 60, 40, 255,
      ]),
    };
    const loadedImages = new Map<string, HTMLImageElement>([
      ["/samples/bg-photo.png", createMockImageFromBuffer(bgBuf)],
      ["/samples/glow-overlay.png", createMockImageFromBuffer(topBuf)],
    ]);

    const mainCanvas = createPixelBackedCanvas(4, 1);
    const hist = renderPhotoProToCanvas(mainCanvas.canvas, project, loadedImages, {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      activeLayerId: glowLayer.id,
      createOffscreenCanvas: (w, h) => createPixelBackedCanvas(w, h).canvas,
    });
    expect(hist).not.toBeNull();
    // 左px (背景250): blend_into_highlights により上層が透けて背景の白(250)が露出
    expect([
      mainCanvas.buffer.data[0],
      mainCanvas.buffer.data[1],
      mainCanvas.buffer.data[2],
    ]).toEqual([250, 250, 250]);
    // 右px (背景40): 上層の赤(220,60,40)がそのまま不透明で合成される
    expect([
      mainCanvas.buffer.data[8],
      mainCanvas.buffer.data[9],
      mainCanvas.buffer.data[10],
    ]).toEqual([220, 60, 40]);

    // 前後比較 (bypassAdjustment: true) では Blend-If を通さず上層が全面に描かれる
    const beforeCanvas = createPixelBackedCanvas(4, 1);
    renderPhotoProToCanvas(beforeCanvas.canvas, project, loadedImages, {
      bypassAdjustment: true,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      activeLayerId: glowLayer.id,
      createOffscreenCanvas: (w, h) => createPixelBackedCanvas(w, h).canvas,
    });
    expect([
      beforeCanvas.buffer.data[0],
      beforeCanvas.buffer.data[1],
      beforeCanvas.buffer.data[2],
    ]).toEqual([220, 60, 40]);

    // 3. PhotoInspector の効果・変形 -> fx スタイル内に純日本語 BlendIfPanel が表示される
    const effectsCat = PHOTO_INSPECTOR_CATEGORIES.find((cat) => cat.id === "effects");
    expect(effectsCat?.sections).toEqual([
      "layerStyles",
      "magicWand",
      "liquify",
      "filters",
      "transform",
    ]);

    const studio = buildMockStudioController(project, {
      selectedLayerId: glowLayer.id,
      density: "laptop",
    });
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio,
        initialOpenSection: "layerStyles",
      }),
    );

    // ヘッダー分離構造（PR #269）を維持したまま fx セクション内に収まる
    expect(inspectorHtml).toContain('data-testid="photo-inspector-header"');
    expect(inspectorHtml).toContain('data-testid="photo-inspector-scroll-area"');
    expect(inspectorHtml).toContain('data-testid="photo-inspector-blend-if-subsection"');
    expect(inspectorHtml).toContain('data-testid="blend-if-panel"');
    expect(inspectorHtml).toContain('data-testid="photo-blend-if-badge"');

    // 単体 BlendIfPanel の純日本語UI・4プリセット・4チャンネル・カーブ・単一リセットボタン検証
    const panelHtml = renderToStaticMarkup(
      createElement(BlendIfPanel, {
        config: applied,
        layerName: glowLayer.name,
        onChange: () => {},
      }),
    );
    expect(panelHtml).toContain("輝度ブレンド条件");
    expect(panelHtml).toContain("対象チャンネル");
    for (const ch of BLEND_IF_CHANNELS) {
      expect(panelHtml).toContain(`data-testid="blend-if-channel-${ch.id}"`);
      expect(panelHtml).toContain(`>${ch.label}<`);
    }
    for (const preset of BLEND_IF_PRESETS) {
      expect(panelHtml).toContain(`data-testid="blend-if-preset-${preset.id}"`);
      expect(panelHtml).toContain(preset.label);
    }
    expect(panelHtml).toContain("このレイヤー");
    expect(panelHtml).toContain("下のレイヤー");
    expect(panelHtml).toContain("暗部切り抜き");
    expect(panelHtml).toContain("暗部フェザー");
    expect(panelHtml).toContain("明部フェザー");
    expect(panelHtml).toContain("明部切り抜き");
    expect(panelHtml).toContain('data-testid="blend-if-this-curve"');
    expect(panelHtml).toContain('data-testid="blend-if-underlying-curve"');

    // リセットボタンはパネル内に 1 つだけ
    const resetButtons = panelHtml.match(/>リセット</g) ?? [];
    expect(resetButtons).toHaveLength(1);
    const resetAriaButtons = panelHtml.match(/リセット/g) ?? [];
    expect(panelHtml).toContain('data-testid="blend-if-reset-btn"');
    expect(resetAriaButtons.length).toBeGreaterThanOrEqual(1);

    // 英語専門用語が UI 文言に露出していない
    const visibleText = panelHtml.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toMatch(/\b(Blend-If|Gray|Clip|Feather|Preset|Reset|Underlying)\b/i);

    // リセットで初期状態へ戻る
    const resetResult = photoProActions.resetLayerBlendIf(glowLayer.id, project.id);
    expect(resetResult).toEqual(createDefaultBlendIfConfig());
    expect(hasActiveBlendIfForLayer(getPhotoProState(), glowLayer.id, project.id)).toBe(false);
  });
});
