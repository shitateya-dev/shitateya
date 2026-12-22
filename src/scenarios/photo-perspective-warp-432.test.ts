import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { PerspectiveWarpPanel } from "../features/photo/PerspectiveWarpPanel";
import {
  applyPerspectiveWarpPreset,
  applyPerspectiveWarpToImageData,
  applyPerspectiveWarpToRgba,
  clampCornerUpdateToValidQuad,
  computePerspectiveGridLines,
  createDefaultPerspectiveWarpConfig,
  hasActivePerspectiveWarp,
  isValidConvexPerspectiveQuad,
  normalizePerspectiveWarpConfig,
  PERSPECTIVE_WARP_PRESETS,
  type PerspectiveQuadCorners,
  projectPointWithHomography,
  sanitizePerspectiveCorners,
  solveProjectiveHomography,
  UNIT_SQUARE_CORNERS,
  updatePerspectiveWarpKeystone,
} from "../features/photo/perspectiveWarpEngine";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  PHOTO_PERSPECTIVE_WARP_STORAGE_KEY,
  photoProActions,
  resolveLayerPerspectiveWarp,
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

/**
 * Generates a deterministic 4-quadrant test card:
 * - Top-Left: Red (240, 30, 30)
 * - Top-Right: Green (30, 220, 40)
 * - Bottom-Right: Blue (30, 70, 240)
 * - Bottom-Left: Yellow (245, 225, 30)
 */
function createFourQuadrantTestCard(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const right = x >= halfW;
      const bottom = y >= halfH;
      if (!right && !bottom) {
        data[idx] = 240;
        data[idx + 1] = 30;
        data[idx + 2] = 30;
      } else if (right && !bottom) {
        data[idx] = 30;
        data[idx + 1] = 220;
        data[idx + 2] = 40;
      } else if (right && bottom) {
        data[idx] = 30;
        data[idx + 1] = 70;
        data[idx + 2] = 240;
      } else {
        data[idx] = 245;
        data[idx + 1] = 225;
        data[idx + 2] = 30;
      }
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function sampleRgbaAt(
  data: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const idx = (y * width + x) * 4;
  return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
}

function createRasterMockCanvas(
  width: number,
  height: number,
  seedBuffer: PixelBufferLike,
  isBackgroundTarget = false,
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

  let globalAlpha = 1;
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
      globalAlpha = ctx.globalAlpha;
    },
    restore: () => {
      ctx.globalAlpha = globalAlpha;
    },
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    clearRect: () => {
      buffer.data.fill(0);
    },
    fillRect: () => {
      if (isBackgroundTarget && ctx.fillStyle === "#141518") {
        for (let i = 0; i < buffer.data.length; i += 4) {
          buffer.data[i] = 20;
          buffer.data[i + 1] = 21;
          buffer.data[i + 2] = 24;
          buffer.data[i + 3] = 255;
        }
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

  return { canvas, buffer };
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
    undo: noopAsync,
    redo: noopAsync,
    ...overrides,
  } as unknown as StudioStateController;
}

beforeEach(() => {
  installMockLocalStorage();
  photoProActions.resetPhotoProState();
});

afterEach(() => {
  photoProActions.resetPhotoProState();
});

describe("Issue #432: Photo Studio 4隅透視変形・台形補正（ホモグラフィ実ピクセル変換・プレビュー＝書き出し一致）", () => {
  it("シナリオ 1 (4-Corner Homography Accuracy): 四隅ホモグラフィが既知の4象限色を正確に変換し、外側を透過、グリッド線はピクセルへ焼き込まない", () => {
    const quad: PerspectiveQuadCorners = [
      { x: 0.16, y: 0.14 }, // topLeft
      { x: 0.88, y: 0.22 }, // topRight
      { x: 0.82, y: 0.86 }, // bottomRight
      { x: 0.18, y: 0.92 }, // bottomLeft
    ];

    // 1. Exact 3x3 projective homography verification (H_inv maps dest corners -> unit square)
    const hInv = solveProjectiveHomography(quad, UNIT_SQUARE_CORNERS);
    expect(hInv).not.toBeNull();
    if (hInv) {
      for (let i = 0; i < 4; i += 1) {
        const mapped = projectPointWithHomography(hInv, quad[i].x, quad[i].y);
        expect(mapped).not.toBeNull();
        expect(mapped?.x).toBeCloseTo(UNIT_SQUARE_CORNERS[i].x, 6);
        expect(mapped?.y).toBeCloseTo(UNIT_SQUARE_CORNERS[i].y, 6);
      }
    }

    // 2. Real-pixel warp verification in both bicubic (default) and bilinear modes
    const card = createFourQuadrantTestCard(100, 100);
    const bicubicCfg = {
      ...createDefaultPerspectiveWarpConfig(),
      corners: quad,
      interpolation: "bicubic" as const,
      showGridOverlay: true,
    };
    const bilinearCfg = {
      ...bicubicCfg,
      interpolation: "bilinear" as const,
    };

    const bicubicOut = applyPerspectiveWarpToRgba(card.data, card.width, card.height, bicubicCfg);
    const bilinearOut = applyPerspectiveWarpToRgba(card.data, card.width, card.height, bilinearCfg);

    // Destination points safely inside each warped corner quadrant
    for (const out of [bicubicOut, bilinearOut]) {
      // Near warped top-left (26, 24) -> Red
      const [tlR, tlG, tlB, tlA] = sampleRgbaAt(out, 100, 26, 24);
      expect(tlA).toBe(255);
      expect(tlR).toBeGreaterThan(210);
      expect(tlG).toBeLessThan(60);
      expect(tlB).toBeLessThan(60);

      // Near warped top-right (78, 32) -> Green
      const [trR, trG, trB, trA] = sampleRgbaAt(out, 100, 78, 32);
      expect(trA).toBe(255);
      expect(trG).toBeGreaterThan(190);
      expect(trR).toBeLessThan(60);
      expect(trB).toBeLessThan(70);

      // Near warped bottom-right (74, 78) -> Blue
      const [brR, brG, brB, brA] = sampleRgbaAt(out, 100, 74, 78);
      expect(brA).toBe(255);
      expect(brB).toBeGreaterThan(210);
      expect(brR).toBeLessThan(60);
      expect(brG).toBeLessThan(95);

      // Near warped bottom-left (26, 82) -> Yellow
      const [blR, blG, blB, blA] = sampleRgbaAt(out, 100, 26, 82);
      expect(blA).toBe(255);
      expect(blR).toBeGreaterThan(215);
      expect(blG).toBeGreaterThan(195);
      expect(blB).toBeLessThan(60);

      // Outside quad corners -> strictly transparent (alpha === 0)
      expect(sampleRgbaAt(out, 100, 2, 2)[3]).toBe(0);
      expect(sampleRgbaAt(out, 100, 97, 2)[3]).toBe(0);
      expect(sampleRgbaAt(out, 100, 97, 97)[3]).toBe(0);
      expect(sampleRgbaAt(out, 100, 2, 97)[3]).toBe(0);
    }

    // 3. 3x3 guide overlay flag NEVER bakes into output pixels
    const noGridOut = applyPerspectiveWarpToRgba(card.data, card.width, card.height, {
      ...bicubicCfg,
      showGridOverlay: false,
    });
    expect(maxAbsBufferDiff(bicubicOut, noGridOut)).toBe(0);

    // 4. 3x3 projective grid lines compute exactly 4 interior lines (2 vertical + 2 horizontal)
    const gridLines = computePerspectiveGridLines(quad, 3);
    expect(gridLines).toHaveLength(4);
  });

  it("シナリオ 2 (Built-in Keystone & Mockup Presets): 建築あおり補正（縦）など5種プリセットと台形補正スライダーが実ピクセルを明確に変形する", () => {
    expect(PERSPECTIVE_WARP_PRESETS).toHaveLength(5);
    const card = createFourQuadrantTestCard(80, 80);

    const vKeystone = applyPerspectiveWarpPreset("vertical_keystone_fix");
    expect(vKeystone.enabled).toBe(true);
    expect(vKeystone.bypassed).toBe(false);
    expect(vKeystone.verticalKeystone).toBeLessThan(0);
    // Upward tilt fix narrows bottom corners symmetrically while keeping top corners at 0..1
    expect(vKeystone.corners[0].x).toBe(0);
    expect(vKeystone.corners[1].x).toBe(1);
    expect(vKeystone.corners[3].x).toBeGreaterThan(0.1);
    expect(vKeystone.corners[2].x).toBeLessThan(0.9);
    expect(vKeystone.corners[3].x + vKeystone.corners[2].x).toBeCloseTo(1, 3);

    const presetHashes = new Set<string>();
    const baselineHash = hashRgbaBuffer(card.data);
    for (const preset of PERSPECTIVE_WARP_PRESETS) {
      const cfg = applyPerspectiveWarpPreset(preset.id);
      expect(isValidConvexPerspectiveQuad(cfg.corners)).toBe(true);
      expect(hasActivePerspectiveWarp(cfg)).toBe(true);
      const out = applyPerspectiveWarpToRgba(card.data, card.width, card.height, cfg);
      const hash = hashRgbaBuffer(out);
      expect(hash).not.toBe(baselineHash);
      presetHashes.add(hash);
    }
    // All 5 presets produce distinct warped pixel outputs
    expect(presetHashes.size).toBe(5);

    // Convenience keystone sliders clamp safely and update corners symmetrically
    const sliderCfg = updatePerspectiveWarpKeystone(createDefaultPerspectiveWarpConfig(), {
      verticalKeystone: 80, // clamped to +50
      horizontalKeystone: -90, // clamped to -50
    });
    expect(sliderCfg.verticalKeystone).toBe(50);
    expect(sliderCfg.horizontalKeystone).toBe(-50);
    expect(isValidConvexPerspectiveQuad(sliderCfg.corners)).toBe(true);
  });

  it("シナリオ 3 (Degeneracy & Non-Convex Clamp Safety): ねじれ・潰れ・範囲外・NaN 入力でもクラッシュや NaN を出さず安全にクランプする", () => {
    // Twisted bowtie quad (topLeft & topRight swapped)
    const bowtieQuad: PerspectiveQuadCorners = [
      { x: 0.9, y: 0.1 },
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.9 },
      { x: 0.1, y: 0.9 },
    ];
    expect(isValidConvexPerspectiveQuad(bowtieQuad)).toBe(false);

    // Collapsed zero-area line
    const collapsedQuad: PerspectiveQuadCorners = [
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
    ];
    expect(isValidConvexPerspectiveQuad(collapsedQuad)).toBe(false);
    expect(solveProjectiveHomography(collapsedQuad, UNIT_SQUARE_CORNERS)).toBeNull();

    // Dragging topLeft far across the diagonal into bottomRight territory safely clamps
    const clampedDrag = clampCornerUpdateToValidQuad(UNIT_SQUARE_CORNERS, 0, { x: 1.4, y: 1.4 });
    expect(isValidConvexPerspectiveQuad(clampedDrag)).toBe(true);
    expect(solveProjectiveHomography(clampedDrag, UNIT_SQUARE_CORNERS)).not.toBeNull();

    // sanitizePerspectiveCorners & normalizePerspectiveWarpConfig reject NaN / Infinity / bowtie
    const sanitized = sanitizePerspectiveCorners([
      { x: Number.NaN, y: Number.POSITIVE_INFINITY },
      { x: 99, y: -99 },
      { x: 0.5, y: 0.5 },
      { x: 0.5, y: 0.5 },
    ]);
    expect(isValidConvexPerspectiveQuad(sanitized)).toBe(true);

    const normalized = normalizePerspectiveWarpConfig({
      enabled: true,
      bypassed: false,
      corners: bowtieQuad,
      verticalKeystone: Number.NaN,
      horizontalKeystone: 999,
      interpolation: "invalid_mode",
    });
    expect(isValidConvexPerspectiveQuad(normalized.corners)).toBe(true);
    expect(normalized.verticalKeystone).toBe(0);
    expect(normalized.horizontalKeystone).toBe(50);
    expect(normalized.interpolation).toBe("bicubic");

    // Passing a manually constructed degenerate config to applyPerspectiveWarpToImageData never throws or produces NaN
    const card = createFourQuadrantTestCard(32, 32);
    const snapshot = new Uint8ClampedArray(card.data);
    applyPerspectiveWarpToImageData(card, {
      ...createDefaultPerspectiveWarpConfig(),
      corners: bowtieQuad,
    });
    // Because bowtie sanitizes to identity fallback, original pixels remain intact and valid
    expect(maxAbsBufferDiff(card.data, snapshot)).toBe(0);
  });

  it("シナリオ 4 (Preview == Export Parity & Exact Bypass/Reset Restoration): ライブプレビューと書き出しが完全一致し、バイパス・元画像比較・リセットで元ピクセルハッシュをビット同一復元する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "PerspectiveWarp_Scenario_432",
      canvas: { width: 96, height: 64, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "看板デザイン.png",
      kind: "image",
      sourcePath: "/samples/signboard.png",
    });
    const layerId = project.layers[0].id;
    const seedPhoto = createFourQuadrantTestCard(96, 64);

    const renderViaPipeline = (
      width: number,
      height: number,
      bypassAdjustment = false,
    ): PixelBufferLike => {
      const target = createRasterMockCanvas(width, height, seedPhoto, true);
      renderPhotoProToCanvas(target.canvas, project, new Map(), {
        bypassAdjustment,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
        activeLayerId: layerId,
        createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, seedPhoto).canvas,
      });
      return target.buffer;
    };

    const baselinePreview = renderViaPipeline(96, 64);
    const baselineHash = hashRgbaBuffer(baselinePreview.data);

    // Apply mockup_right_angle preset -> real pixels change dramatically
    photoProActions.applyLayerPerspectiveWarpPreset(layerId, "mockup_right_angle", project.id);
    const livePreviewBuf = renderViaPipeline(96, 64);
    const liveHash = hashRgbaBuffer(livePreviewBuf.data);
    expect(liveHash).not.toBe(baselineHash);
    expect(maxAbsBufferDiff(livePreviewBuf.data, baselinePreview.data)).toBeGreaterThan(100);

    // Export canvas render (same renderer path as PNG/JPEG/WebP export) matches preview 100%
    const exportSameSizeBuf = renderViaPipeline(96, 64);
    expect(hashRgbaBuffer(exportSameSizeBuf.data)).toBe(liveHash);
    expect(maxAbsBufferDiff(exportSameSizeBuf.data, livePreviewBuf.data)).toBe(0);

    // High-resolution export (2x dimensions) renders matching warped quad geometry
    const exportHiResBuf = renderViaPipeline(192, 128);
    // Top-right corner outside mockup_right_angle quad should be background (#141518), not bright Green
    const [hiCornerR, hiCornerG, hiCornerB] = sampleRgbaAt(exportHiResBuf.data, 192, 190, 4);
    expect(hiCornerG).toBeLessThan(60);
    expect(hiCornerR).toBeLessThan(40);
    expect(hiCornerB).toBeLessThan(45);

    // Temporary Bypass (元画像と比較) -> exact original pixel hash restoration!
    photoProActions.toggleLayerPerspectiveWarpBypass(layerId, project.id);
    expect(resolveLayerPerspectiveWarp(getPhotoProState(), layerId, project.id).bypassed).toBe(
      true,
    );
    const bypassedBuf = renderViaPipeline(96, 64);
    expect(hashRgbaBuffer(bypassedBuf.data)).toBe(baselineHash);
    expect(maxAbsBufferDiff(bypassedBuf.data, baselinePreview.data)).toBe(0);

    // Un-bypass -> exact warped pixel hash returns!
    photoProActions.toggleLayerPerspectiveWarpBypass(layerId, project.id);
    const resumedBuf = renderViaPipeline(96, 64);
    expect(hashRgbaBuffer(resumedBuf.data)).toBe(liveHash);
    expect(maxAbsBufferDiff(resumedBuf.data, livePreviewBuf.data)).toBe(0);

    // Split compare before canvas (bypassAdjustment: true) -> exact original pixel hash
    const splitBeforeBuf = renderViaPipeline(96, 64, true);
    expect(hashRgbaBuffer(splitBeforeBuf.data)).toBe(baselineHash);

    // Master disabled -> exact original pixel hash
    photoProActions.toggleLayerPerspectiveWarpEnabled(layerId, project.id);
    const disabledBuf = renderViaPipeline(96, 64);
    expect(hashRgbaBuffer(disabledBuf.data)).toBe(baselineHash);

    // Dragging corner re-enables warp and updates pixels immediately
    photoProActions.setLayerPerspectiveCorner(layerId, 0, { x: 0.24, y: 0.18 }, project.id);
    const cornerDraggedBuf = renderViaPipeline(96, 64);
    expect(hashRgbaBuffer(cornerDraggedBuf.data)).not.toBe(baselineHash);
    expect(hashRgbaBuffer(cornerDraggedBuf.data)).not.toBe(liveHash);

    // Reset -> exact original pixel hash restored
    photoProActions.resetLayerPerspectiveWarp(layerId, project.id);
    const resetBuf = renderViaPipeline(96, 64);
    expect(hashRgbaBuffer(resetBuf.data)).toBe(baselineHash);
    expect(maxAbsBufferDiff(resetBuf.data, baselinePreview.data)).toBe(0);
  });

  it("シナリオ 5 (Store 永続化・PhotoInspector 初期折りたたみ・純日本語 UI): localStorage 復元、効果・変形カテゴリ内初期折りたたみ、全日本語ラベルを検証する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "PerspectiveWarp_UI_432",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "建物写真.png",
      kind: "image",
      sourcePath: "/samples/building.png",
    });
    const layerId = project.layers[0].id;

    // 1. Store persistence & reload from localStorage
    photoProActions.applyLayerPerspectiveWarpPreset(layerId, "vertical_keystone_fix", project.id);
    expect(globalThis.localStorage.getItem(PHOTO_PERSPECTIVE_WARP_STORAGE_KEY)).toContain(layerId);

    photoProActions.hydratePerspectiveWarpFromStorage();
    const hydrated = resolveLayerPerspectiveWarp(getPhotoProState(), layerId, project.id);
    expect(hydrated.presetId).toBe("vertical_keystone_fix");
    expect(hydrated.verticalKeystone).toBe(-28);

    // 2. PhotoInspector category invariants preserved & <details> collapsed by default
    expect(PHOTO_INSPECTOR_CATEGORIES).toHaveLength(4);
    const effectsCat = PHOTO_INSPECTOR_CATEGORIES.find((cat) => cat.id === "effects");
    expect(effectsCat?.sections).toEqual([
      "layerStyles",
      "magicWand",
      "liquify",
      "filters",
      "transform",
    ]);

    const studio = buildMockStudioController(project, {
      selectedLayerId: layerId,
      density: "laptop",
    });
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "liquify" }),
    );
    const detailsTag = inspectorHtml.match(
      /<details[^>]*data-testid="photo-inspector-perspective-warp-section"[^>]*>/,
    );
    expect(detailsTag).not.toBeNull();
    expect(detailsTag?.[0]).not.toContain(" open");
    expect(detailsTag?.[0]).not.toContain(" hidden");
    expect(inspectorHtml).toContain("透視変形・台形補正");

    // 3. PerspectiveWarpPanel renders all Japanese controls & 5 presets cleanly
    const panelHtml = renderToStaticMarkup(
      createElement(PerspectiveWarpPanel, {
        config: hydrated,
        layerName: project.layers[0].name,
        editActive: false,
        onChange: () => {},
        onToggleEditActive: () => {},
        onReset: () => {},
      }),
    );
    for (const label of [
      "四隅ドラッグ編集",
      "建築あおり補正（縦）",
      "横方向の台形補正",
      "斜めモックアップ（右傾き）",
      "斜めモックアップ（左傾き）",
      "奥行きフロア配置",
      "縦の台形補正（あおり）",
      "横の台形補正",
      "補間方式",
      "バイキュービック（高精細）",
      "バイリニア（高速）",
      "3×3 透視グリッドを表示",
      "四隅の座標を数値で微調整",
      "元画像と比較",
      "初期値に戻す",
    ]) {
      expect(panelHtml).toContain(label);
    }
  });
});
