import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { PenCutoutPanel } from "../features/photo/PenCutoutPanel";
import {
  addPenCutoutPoint,
  applyPenCutoutPreset,
  applyPenCutoutToImageData,
  applyPenCutoutToRgba,
  buildPenCutoutSvgPath,
  closePenCutoutPath,
  createDefaultPenCutoutConfig,
  hasActivePenCutout,
  insertPenCutoutPointOnNearestEdge,
  normalizePenCutoutConfig,
  PEN_CUTOUT_PRESETS,
  type PenCutoutConfig,
  removeLastPenCutoutPoint,
  removePenCutoutPoint,
  reopenPenCutoutPath,
  resetPenCutoutConfig,
  togglePenCutoutBypass,
  updatePenCutoutPoint,
} from "../features/photo/penCutoutEngine";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  PHOTO_PEN_CUTOUT_STORAGE_KEY,
  photoProActions,
  resolveLayerPenCutout,
} from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function installMockLocalStorage(): MemoryStorage {
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  return storage;
}

function maxAbsBufferDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let maxDiff = 0;
  for (let i = 0; i < a.length; i += 1) {
    const diff = Math.abs(a[i] - b[i]);
    if (diff > maxDiff) maxDiff = diff;
  }
  return maxDiff;
}

function hashRgbaBuffer(data: Uint8ClampedArray): string {
  let h = 2166136261;
  for (let i = 0; i < data.length; i += 1) {
    h ^= data[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function createSolidGradientPhoto(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      data[idx] = Math.round((x / Math.max(1, width - 1)) * 200) + 40;
      data[idx + 1] = Math.round((y / Math.max(1, height - 1)) * 180) + 50;
      data[idx + 2] = 180;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function sampleAlphaAt(buf: PixelBufferLike, x: number, y: number): number {
  return buf.data[(y * buf.width + x) * 4 + 3];
}

function countPixelsByAlpha(buf: PixelBufferLike): {
  transparent: number;
  opaque: number;
  semiTransparent: number;
} {
  let transparent = 0;
  let opaque = 0;
  let semiTransparent = 0;
  for (let i = 3; i < buf.data.length; i += 4) {
    const a = buf.data[i];
    if (a === 0) transparent += 1;
    else if (a === 255) opaque += 1;
    else semiTransparent += 1;
  }
  return { transparent, opaque, semiTransparent };
}

function createRasterMockCanvas(
  width: number,
  height: number,
  seedBuffer: PixelBufferLike,
  transparentBackground = false,
) {
  const buffer: PixelBufferLike = {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };

  const compositeOver = (src: Uint8ClampedArray, alphaMul: number) => {
    for (let i = 0; i < buffer.data.length; i += 4) {
      const sa = (src[i + 3] / 255) * alphaMul;
      if (sa <= 0) continue;
      const da = buffer.data[i + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 1e-6) continue;
      for (let c = 0; c < 3; c += 1) {
        const sVal = src[i + c];
        const dVal = buffer.data[i + c];
        buffer.data[i + c] = Math.round((sVal * sa + dVal * da * (1 - sa)) / outA);
      }
      buffer.data[i + 3] = Math.round(outA * 255);
    }
  };

  let savedAlpha = 1;
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "round",
    lineJoin: "round",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    filter: "none",
    font: "12px sans-serif",
    textBaseline: "top",
    textAlign: "left",
    save: () => {
      savedAlpha = ctx.globalAlpha;
    },
    restore: () => {
      ctx.globalAlpha = savedAlpha;
    },
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    clearRect: () => {
      buffer.data.fill(0);
    },
    fillRect: () => {
      if (transparentBackground && ctx.fillStyle === "#141518") {
        // Leave document background transparent so cutout alpha is directly observable
        return;
      }
      if (seedBuffer.width === width && seedBuffer.height === height) {
        buffer.data.set(seedBuffer.data);
      } else {
        for (let y = 0; y < height; y += 1) {
          const sy = Math.min(seedBuffer.height - 1, Math.floor((y / height) * seedBuffer.height));
          for (let x = 0; x < width; x += 1) {
            const sx = Math.min(seedBuffer.width - 1, Math.floor((x / width) * seedBuffer.width));
            const sIdx = (sy * seedBuffer.width + sx) * 4;
            const dIdx = (y * width + x) * 4;
            buffer.data[dIdx] = seedBuffer.data[sIdx];
            buffer.data[dIdx + 1] = seedBuffer.data[sIdx + 1];
            buffer.data[dIdx + 2] = seedBuffer.data[sIdx + 2];
            buffer.data[dIdx + 3] = seedBuffer.data[sIdx + 3];
          }
        }
      }
    },
    strokeRect: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    closePath: () => {},
    arc: () => {},
    ellipse: () => {},
    stroke: () => {},
    fill: () => {},
    fillText: () => {},
    measureText: (txt: string) => ({ width: txt.length * 8 }),
    drawImage: (source: unknown) => {
      const other = source as { __buffer?: PixelBufferLike };
      if (other?.__buffer && other.__buffer.data.length === buffer.data.length) {
        compositeOver(other.__buffer.data, ctx.globalAlpha);
      }
    },
    getImageData: () => ({
      width,
      height,
      data: new Uint8ClampedArray(buffer.data),
    }),
    putImageData: (img: { data: Uint8ClampedArray }) => {
      buffer.data.set(img.data);
    },
  };

  const canvas = {
    width,
    height,
    __buffer: buffer,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;

  return { canvas, buffer, ctx: ctx as unknown as CanvasRenderingContext2D };
}

function buildMockStudioController(project: ProjectSnapshotDto_Serialize): StudioStateController {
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
    activePhotoTool: "select",
    setActivePhotoTool: () => {},
    activeVideoTool: "select",
    setActiveVideoTool: () => {},
    playheadMs: 0,
    setPlayheadMs: () => {},
    isPlaying: false,
    setIsPlaying: () => {},
    togglePlay: () => {},
    videoViewportRef: { current: null },
    loadedImages: new Map(),
    loadedMediaElements: new Map(),
    tauriPreviewUrl: null,
    histogram: null,
    setHistogram: () => {},
    cursorInfo: null,
    setCursorInfo: () => {},
    statusText: "",
    setStatusText: () => {},
    busy: false,
    errorText: null,
    clearError: () => {},
    canUndo: false,
    canRedo: false,
    undo: noopAsync,
    redo: noopAsync,
    applyMasterAdjustment: noopAsync,
    resetMasterAdjustment: noopAsync,
    applyColorWheels: noopAsync,
    resetColorWheels: noopAsync,
    toggleLayerVisibility: noopAsync,
    toggleLayerLock: noopAsync,
    setLayerOpacity: noopAsync,
    setLayerBlendMode: noopAsync,
    reorderLayers: noopAsync,
    addLocalImageLayer: noopAsync,
    addDemoPhotoLayer: noopAsync,
    addTextLayer: noopAsync,
    addShapeLayer: noopAsync,
    removeLayer: noopAsync,
    duplicateLayer: noopAsync,
    setLayerTransform: noopAsync,
    addLayerEffect: noopAsync,
    removeLayerEffect: noopAsync,
    setProjectCrop: noopAsync,
    clearProjectCrop: noopAsync,
    resizeCanvas: noopAsync,
    exportPhoto: noopAsync,
    openProjectFromDisk: noopAsync,
    saveProjectToDisk: noopAsync,
    createNewProject: noopAsync,
    timelineAddTrack: noopAsync,
    timelineAddClip: noopAsync,
    timelineAddDemoMediaClip: noopAsync,
    timelineMoveClip: noopAsync,
    timelineTrimClip: noopAsync,
    timelineSplitClip: noopAsync,
    timelineRemoveClip: noopAsync,
    timelineDuplicateClip: noopAsync,
    timelineSetClipSpeed: noopAsync,
    timelineSetClipOpacity: noopAsync,
    timelineSetClipAudio: noopAsync,
    timelineSetClipTransform: noopAsync,
    timelineSetClipEffects: noopAsync,
    timelineSetClipTransition: noopAsync,
    timelineSetTrackMuteSolo: noopAsync,
    timelineAddSubtitle: noopAsync,
    timelineUpdateSubtitle: noopAsync,
    timelineRemoveSubtitle: noopAsync,
    timelineExportVideo: noopAsync,
    refresh: noopAsync,
  } as unknown as StudioStateController;
}

describe("Issue #447: ペン切り抜き（自由輪郭パス・曲線ベジェ）実ピクセル切り抜きシナリオ", () => {
  beforeEach(() => {
    installMockLocalStorage();
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  afterEach(() => {
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  it("シナリオ 1: 閉じた多角形パスで外側ピクセルが alpha===0・内側ピクセルが alpha===255 に実ピクセル切り抜きされる", () => {
    const src = createSolidGradientPhoto(96, 96);
    const originalCopy = new Uint8ClampedArray(src.data);

    let cfg = createDefaultPenCutoutConfig();
    cfg = addPenCutoutPoint(cfg, { x: 0.25, y: 0.25 });
    cfg = addPenCutoutPoint(cfg, { x: 0.75, y: 0.25 });
    cfg = addPenCutoutPoint(cfg, { x: 0.75, y: 0.75 });
    cfg = addPenCutoutPoint(cfg, { x: 0.25, y: 0.75 });
    expect(hasActivePenCutout(cfg)).toBe(false);

    // 未クローズ時はビット同一で無変更
    const openCopy = {
      width: src.width,
      height: src.height,
      data: new Uint8ClampedArray(originalCopy),
    };
    applyPenCutoutToImageData(openCopy, cfg);
    expect(maxAbsBufferDiff(openCopy.data, originalCopy)).toBe(0);

    // パスを閉じて切り抜き実行
    cfg = closePenCutoutPath(cfg);
    expect(hasActivePenCutout(cfg)).toBe(true);

    const cut = { width: src.width, height: src.height, data: new Uint8ClampedArray(originalCopy) };
    const returned = applyPenCutoutToImageData(cut, cfg);
    expect(returned).toBe(cut);

    // 内側（中央）は alpha === 255、かつ元の RGB がそのまま保持される
    const centerIdx = (48 * 96 + 48) * 4;
    expect(cut.data[centerIdx + 3]).toBe(255);
    expect(cut.data[centerIdx]).toBe(originalCopy[centerIdx]);
    expect(cut.data[centerIdx + 1]).toBe(originalCopy[centerIdx + 1]);
    expect(cut.data[centerIdx + 2]).toBe(originalCopy[centerIdx + 2]);

    // 外側（四隅）は alpha === 0
    expect(sampleAlphaAt(cut, 4, 4)).toBe(0);
    expect(sampleAlphaAt(cut, 91, 4)).toBe(0);
    expect(sampleAlphaAt(cut, 4, 91)).toBe(0);
    expect(sampleAlphaAt(cut, 91, 91)).toBe(0);

    const stats = countPixelsByAlpha(cut);
    expect(stats.opaque).toBeGreaterThan(2000);
    expect(stats.transparent).toBeGreaterThan(6000);
  });

  it("シナリオ 2: 滑らかな曲線（smooth_bezier）モードで曲線ベジェ輪郭が実ピクセルに反映され、直線多角形と差異が出る", () => {
    const base = createSolidGradientPhoto(100, 100);
    const diamondPolygon = applyPenCutoutPreset("center_diamond");
    const diamondBezier: PenCutoutConfig = {
      ...diamondPolygon,
      curveMode: "smooth_bezier",
    };

    const polyData = applyPenCutoutToRgba(base.data, base.width, base.height, diamondPolygon);
    const bezierData = applyPenCutoutToRgba(base.data, base.width, base.height, diamondBezier);

    const polyBuf: PixelBufferLike = { width: 100, height: 100, data: polyData };
    const bezierBuf: PixelBufferLike = { width: 100, height: 100, data: bezierData };

    // どちらも中央は alpha === 255、四隅は alpha === 0
    expect(sampleAlphaAt(polyBuf, 50, 50)).toBe(255);
    expect(sampleAlphaAt(bezierBuf, 50, 50)).toBe(255);
    expect(sampleAlphaAt(polyBuf, 2, 2)).toBe(0);
    expect(sampleAlphaAt(bezierBuf, 2, 2)).toBe(0);

    // ひし形の斜辺外側付近 (x=72, y=28) は直線では外(0)だが、滑らかな曲線ベジェでは丸く膨らんで内側(>0)になる
    expect(sampleAlphaAt(polyBuf, 72, 28)).toBe(0);
    expect(sampleAlphaAt(bezierBuf, 72, 28)).toBeGreaterThan(128);
    expect(hashRgbaBuffer(polyData)).not.toBe(hashRgbaBuffer(bezierData));

    // SVG パス文字列も smooth_bezier では三次ベジェ C コマンドを生成する
    const svgBezier = buildPenCutoutSvgPath(diamondBezier.points, "smooth_bezier", true, 100);
    expect(svgBezier).toContain(" C ");
    expect(svgBezier.endsWith("Z")).toBe(true);
  });

  it("シナリオ 3: invert（外側を残す）・境界ぼかし（featherPx）・拡張/縮小（expandPx）が実ピクセルに正確に作用する", () => {
    const base = createSolidGradientPhoto(96, 96);
    const closedRect: PenCutoutConfig = {
      ...createDefaultPenCutoutConfig(),
      closed: true,
      points: [
        { id: "p1", x: 0.25, y: 0.25 },
        { id: "p2", x: 0.75, y: 0.25 },
        { id: "p3", x: 0.75, y: 0.75 },
        { id: "p4", x: 0.25, y: 0.75 },
      ],
    };

    // 1. invert: true で内側が 0・外側が 255 に反転する
    const invertedBuf: PixelBufferLike = {
      width: 96,
      height: 96,
      data: applyPenCutoutToRgba(base.data, 96, 96, { ...closedRect, invert: true }),
    };
    expect(sampleAlphaAt(invertedBuf, 48, 48)).toBe(0);
    expect(sampleAlphaAt(invertedBuf, 6, 6)).toBe(255);
    expect(sampleAlphaAt(invertedBuf, 90, 90)).toBe(255);

    // 2. featherPx > 0 で境界に沿って中間透過ピクセル (0 < alpha < 255) が滑らかに生成される
    const featheredBuf: PixelBufferLike = {
      width: 96,
      height: 96,
      data: applyPenCutoutToRgba(base.data, 96, 96, { ...closedRect, featherPx: 10 }),
    };
    const featherStats = countPixelsByAlpha(featheredBuf);
    expect(featherStats.semiTransparent).toBeGreaterThan(200);
    // 境界ライン上 (x=24, y=48) は 0 < alpha < 255 の滑らかな中間透過
    const edgeAlpha = sampleAlphaAt(featheredBuf, 24, 48);
    expect(edgeAlpha).toBeGreaterThan(0);
    expect(edgeAlpha).toBeLessThan(255);

    // 3. expandPx > 0 で切り抜き面積が増え、expandPx < 0 で縮小する
    const normalStats = countPixelsByAlpha({
      width: 96,
      height: 96,
      data: applyPenCutoutToRgba(base.data, 96, 96, closedRect),
    });
    const expandedStats = countPixelsByAlpha({
      width: 96,
      height: 96,
      data: applyPenCutoutToRgba(base.data, 96, 96, { ...closedRect, expandPx: 6 }),
    });
    const contractedStats = countPixelsByAlpha({
      width: 96,
      height: 96,
      data: applyPenCutoutToRgba(base.data, 96, 96, { ...closedRect, expandPx: -6 }),
    });
    expect(expandedStats.opaque).toBeGreaterThan(normalStats.opaque);
    expect(contractedStats.opaque).toBeLessThan(normalStats.opaque);
  });

  it("シナリオ 4: bypassed・enabled=false・リセットで元ピクセルがバイト単位で完全復元される", () => {
    const base = createSolidGradientPhoto(64, 64);
    const activeCfg = applyPenCutoutPreset("organic_oval");

    const cutData = applyPenCutoutToRgba(base.data, 64, 64, activeCfg);
    expect(maxAbsBufferDiff(cutData, base.data)).toBeGreaterThan(200);

    // bypassed: true -> ビット同一
    const bypassedCfg = togglePenCutoutBypass(activeCfg);
    const bypassedBuf = { width: 64, height: 64, data: new Uint8ClampedArray(base.data) };
    applyPenCutoutToImageData(bypassedBuf, bypassedCfg);
    expect(maxAbsBufferDiff(bypassedBuf.data, base.data)).toBe(0);

    // enabled: false -> ビット同一
    const disabledBuf = { width: 64, height: 64, data: new Uint8ClampedArray(base.data) };
    applyPenCutoutToImageData(disabledBuf, { ...activeCfg, enabled: false });
    expect(maxAbsBufferDiff(disabledBuf.data, base.data)).toBe(0);

    // reset -> ビット同一
    const resetBuf = { width: 64, height: 64, data: new Uint8ClampedArray(base.data) };
    applyPenCutoutToImageData(resetBuf, resetPenCutoutConfig());
    expect(maxAbsBufferDiff(resetBuf.data, base.data)).toBe(0);
  });

  it("シナリオ 5: renderPhotoProToCanvas でライブプレビューと書き出しキャンバスがビット同一になり、編集パス線は書き出しに混入しない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "PenCutoutParity",
      canvas: { width: 96, height: 96, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "商品写真",
      kind: "image",
      sourcePath: "/samples/product.png",
    });
    const layerId = withLayer.layers[withLayer.layers.length - 1].id;
    const seed = createSolidGradientPhoto(96, 96);

    // ベースライン描画（切り抜きなし）
    const baseline = createRasterMockCanvas(96, 96, seed, true);
    renderPhotoProToCanvas(baseline.canvas, withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: layerId,
      strokes: [],
      createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, seed, true).canvas,
    });

    // ストア経由でプリセット適用＋編集モードON＋パスガイド表示ON
    photoProActions.applyLayerPenCutoutPreset(layerId, "product_arch", withLayer.id);
    photoProActions.setPenCutoutEditActive(true);

    // 1. ライブプレビュー経路（options.layerPenCutout 明示渡し）
    const previewCanvas = createRasterMockCanvas(96, 96, seed, true);
    renderPhotoProToCanvas(previewCanvas.canvas, withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      layerPenCutout: {
        [layerId]: resolveLayerPenCutout(getPhotoProState(), layerId, withLayer.id),
      },
      activeLayerId: layerId,
      strokes: [],
      createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, seed, true).canvas,
    });

    // 2. 書き出し経路（SnsBatchExportModal / PNG・WebP 書き出しと同様に store 自動解決で描画）
    const exportCanvas = createRasterMockCanvas(96, 96, seed, true);
    renderPhotoProToCanvas(exportCanvas.canvas, withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: layerId,
      strokes: [],
      createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, seed, true).canvas,
    });

    // プレビューと書き出しが完全ビット同一
    expect(maxAbsBufferDiff(previewCanvas.buffer.data, exportCanvas.buffer.data)).toBe(0);
    // ベースラインとは確実に異なり、四隅が透過 alpha === 0・中央は alpha === 255
    expect(hashRgbaBuffer(exportCanvas.buffer.data)).not.toBe(hashRgbaBuffer(baseline.buffer.data));
    expect(sampleAlphaAt(exportCanvas.buffer, 48, 48)).toBe(255);
    expect(sampleAlphaAt(exportCanvas.buffer, 2, 2)).toBe(0);
    expect(sampleAlphaAt(exportCanvas.buffer, 93, 2)).toBe(0);

    // showPathOverlay を OFF にしても書き出しピクセルは 1 バイトも変わらない（ガイド線非焼き込み証明）
    const currentCfg = photoProActions.getLayerPenCutout(layerId, withLayer.id);
    photoProActions.setLayerPenCutout(
      layerId,
      { ...currentCfg, showPathOverlay: false },
      withLayer.id,
    );
    const exportNoOverlay = createRasterMockCanvas(96, 96, seed, true);
    renderPhotoProToCanvas(exportNoOverlay.canvas, withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: layerId,
      strokes: [],
      createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, seed, true).canvas,
    });
    expect(maxAbsBufferDiff(exportCanvas.buffer.data, exportNoOverlay.buffer.data)).toBe(0);

    // バイパス（元画像と比較）するとベースラインと完全一致
    photoProActions.toggleLayerPenCutoutBypass(layerId, withLayer.id);
    const bypassedCanvas = createRasterMockCanvas(96, 96, seed, true);
    renderPhotoProToCanvas(bypassedCanvas.canvas, withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: layerId,
      strokes: [],
      createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, seed, true).canvas,
    });
    expect(maxAbsBufferDiff(bypassedCanvas.buffer.data, baseline.buffer.data)).toBe(0);
  });

  it("シナリオ 6: 頂点の追加・辺への挿入・移動・削除・再編集・プリセット全5種・localStorage永続化と排他切替が正しく動作する", () => {
    const projectId = "proj-pen-447";
    const layerId = "layer-hero";

    // 全5プリセットが有効な閉パスを生成
    for (const preset of PEN_CUTOUT_PRESETS) {
      const applied = photoProActions.applyLayerPenCutoutPreset(layerId, preset.id, projectId);
      expect(applied.closed).toBe(true);
      expect(applied.points.length).toBeGreaterThanOrEqual(4);
      expect(hasActivePenCutout(applied)).toBe(true);
    }

    // 頂点の移動・辺挿入・削除・再オープン・復元
    let cfg = photoProActions.getLayerPenCutout(layerId, projectId);
    const initialCount = cfg.points.length;
    cfg = insertPenCutoutPointOnNearestEdge(cfg, { x: 0.5, y: 0.15 });
    expect(cfg.points.length).toBe(initialCount + 1);
    const insertedPt = cfg.points.find(
      (p) => Math.abs(p.x - 0.5) < 0.01 && Math.abs(p.y - 0.15) < 0.01,
    );
    expect(insertedPt).toBeDefined();
    const insertedId = insertedPt?.id ?? "";
    cfg = updatePenCutoutPoint(cfg, insertedId, { x: 0.52, y: 0.18 });
    expect(cfg.points.find((p) => p.id === insertedId)?.x).toBe(0.52);
    cfg = removePenCutoutPoint(cfg, insertedId);
    expect(cfg.points.length).toBe(initialCount);
    cfg = reopenPenCutoutPath(cfg);
    expect(cfg.closed).toBe(false);
    cfg = removeLastPenCutoutPoint(cfg);
    expect(cfg.points.length).toBe(initialCount - 1);

    // localStorage 永続化と再ハイドレート
    photoProActions.setLayerPenCutout(layerId, closePenCutoutPath(cfg), projectId);
    const storedRaw = globalThis.localStorage.getItem(PHOTO_PEN_CUTOUT_STORAGE_KEY);
    expect(storedRaw).toBeTruthy();
    const parsed = normalizePenCutoutConfig(
      JSON.parse(storedRaw ?? "{}").layerPenCutoutByProject[projectId][layerId],
    );
    expect(parsed.closed).toBe(true);
    expect(parsed.points.length).toBe(initialCount - 1);

    // 透視変形編集モードとの排他切替
    photoProActions.setPerspectiveWarpEditActive(true);
    expect(getPhotoProState().perspectiveWarpEditActive).toBe(true);
    photoProActions.setPenCutoutEditActive(true);
    expect(getPhotoProState().penCutoutEditActive).toBe(true);
    expect(getPhotoProState().perspectiveWarpEditActive).toBe(false);
  });

  it("シナリオ 7: PhotoInspector の効果・変形カテゴリ内で既定折りたたみ配置され、日本語UIと高コントラストselectが描画される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "InspectorCheck",
      canvas: { width: 640, height: 480, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "モデル写真",
      kind: "image",
      sourcePath: "/samples/model.png",
    });
    const studio = buildMockStudioController(withLayer);

    // 効果・変形カテゴリが存在し、初期状態では <details> が閉じている（open 属性なし）
    expect(PHOTO_INSPECTOR_CATEGORIES.some((c) => c.id === "effects")).toBe(true);
    const defaultHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "layerStyles" }),
    );
    expect(defaultHtml).toContain('data-testid="photo-inspector-pen-cutout-section"');
    expect(defaultHtml).toContain("ペン切り抜き（自由輪郭パス）");
    expect(defaultHtml).not.toMatch(
      /<details[^>]*data-testid="photo-inspector-pen-cutout-section"[^>]*\bopen\b/,
    );

    // PenCutoutPanel 単体描画で主要コントロール・日本語プリセット・select が正しく出力される
    const panelHtml = renderToStaticMarkup(
      createElement(PenCutoutPanel, {
        config: applyPenCutoutPreset("center_diamond"),
        layerName: "モデル写真",
        editActive: false,
        onChange: () => {},
        onToggleEditActive: () => {},
      }),
    );
    expect(panelHtml).toContain("画面上で輪郭を描く");
    expect(panelHtml).toContain("内側を残す");
    expect(panelHtml).toContain("外側を残す");
    expect(panelHtml).toContain("境界ぼかし（フェザー）");
    expect(panelHtml).toContain("輪郭の拡張・縮小");
    expect(panelHtml).toContain("中央ひし形切り抜き");
    expect(panelHtml).toContain("商品アーチ（滑らか曲線）");
    expect(panelHtml).toContain('data-testid="pen-cutout-curve-mode-select"');
  });
});
