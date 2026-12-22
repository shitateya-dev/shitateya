import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { PhotoDetailDehazePanel } from "../features/photo/PhotoDetailDehazePanel";
import {
  applyPhotoDetailDehazeToRgba,
  createDefaultPhotoDetailDehazeSpec,
  createPhotoDetailSpecFromPreset,
  hasActivePhotoDetailDehaze,
  PHOTO_DETAIL_PRESETS,
} from "../features/photo/photoDetailDehazeEngine";
import {
  getPhotoDetailDehazeState,
  PHOTO_DETAIL_DEHAZE_STORAGE_KEY,
  photoDetailDehazeActions,
  resolveLayerPhotoDetailDehaze,
  resolveProjectPhotoDetailDehazeMap,
} from "../features/photo/photoDetailDehazeStore";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import { photoProActions } from "../features/photo/photoProStore";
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

function computeLumaStats(rgba: Uint8ClampedArray, width: number, height: number) {
  let minL = 255;
  let maxL = 0;
  let sum = 0;
  const n = width * height;
  const lumas = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const off = i * 4;
    const l = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
    lumas[i] = l;
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
    sum += l;
  }
  const mean = sum / Math.max(1, n);
  let varSum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = lumas[i] - mean;
    varSum += d * d;
  }
  return {
    min: minL,
    max: maxL,
    range: maxL - minL,
    mean,
    std: Math.sqrt(varSum / Math.max(1, n)),
  };
}

function computeChromaSpeckleStd(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  margin = 4,
): number {
  const cbVals: number[] = [];
  const crVals: number[] = [];
  for (let y = margin; y < height - margin; y += 1) {
    for (let x = margin; x < width - margin; x += 1) {
      const off = (y * width + x) * 4;
      const r = rgba[off];
      const g = rgba[off + 1];
      const b = rgba[off + 2];
      cbVals.push(-0.168736 * r - 0.331264 * g + 0.5 * b);
      crVals.push(0.5 * r - 0.418688 * g - 0.081312 * b);
    }
  }
  const stdOf = (arr: number[]) => {
    const mean = arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
    const v = arr.reduce((a, b) => a + (b - mean) * (b - mean), 0) / Math.max(1, arr.length);
    return Math.sqrt(v);
  };
  return (stdOf(cbVals) + stdOf(crVals)) * 0.5;
}

/**
 * Generates a realistic foggy, low-contrast washed-out photo (RGB 140..210 with atmospheric veil).
 */
function createFoggyWashedOutImage(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const nx = x / Math.max(1, width - 1);
      const ny = y / Math.max(1, height - 1);
      // Sky top (bright veil ~205..210), foggy mountain silhouette bottom-left (~140..158)
      const isMountain = ny > 0.48 + 0.14 * Math.sin(nx * Math.PI * 2.2);
      if (isMountain) {
        data[idx] = Math.round(140 + nx * 16);
        data[idx + 1] = Math.round(148 + ny * 12);
        data[idx + 2] = Math.round(145 + nx * 10);
      } else {
        data[idx] = Math.round(192 + (1 - ny) * 18);
        data[idx + 1] = Math.round(196 + (1 - ny) * 14);
        data[idx + 2] = Math.round(202 + (1 - ny) * 8);
      }
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * Generates a step-edge chart with a flat sky region on top and a high-contrast vertical step edge below.
 */
function createStepEdgeAndFlatSkyChart(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  const midX = Math.floor(width / 2);
  const splitY = Math.floor(height * 0.35);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (y < splitY) {
        // Uniform flat sky patch (very subtle 1-level gradient below USM threshold)
        const sky = x % 2 === 0 ? 180 : 181;
        data[idx] = sky - 20;
        data[idx + 1] = sky - 5;
        data[idx + 2] = sky + 15;
      } else {
        // Midtone vertical step edge: left 92, right 164 (delta = 72)
        const v = x < midX ? 92 : 164;
        data[idx] = v;
        data[idx + 1] = v;
        data[idx + 2] = v;
      }
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * Generates a uniform midtone patch contaminated with deterministic checkerboard + salt-and-pepper + chroma speckle noise.
 */
function createNoisySpecklePatch(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const checker = (x + y) % 2 === 0 ? 24 : -24;
      const hash = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      const chromaR = ((hash & 31) - 16) * 2.2;
      const chromaB = (((hash >> 5) & 31) - 16) * 2.2;
      let baseLuma = 128 + checker;
      // Inject deterministic salt-and-pepper impulses every 7x7 cell
      if (x > 2 && x < width - 3 && y > 2 && y < height - 3 && x % 7 === 3 && y % 7 === 3) {
        baseLuma = (x + y) % 2 === 0 ? 245 : 15;
      }
      data[idx] = Math.max(0, Math.min(255, Math.round(baseLuma + chromaR)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(baseLuma - (chromaR + chromaB) * 0.35)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(baseLuma + chromaB)));
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function createRasterMockCanvas(
  width: number,
  height: number,
  seedImage?: PixelBufferLike,
): { canvas: HTMLCanvasElement; buffer: PixelBufferLike } {
  const buffer: PixelBufferLike = {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };

  let fillStyle = "#141518";
  const ctx = {
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    rect: () => {},
    clip: () => {},
    stroke: () => {},
    fill: () => {},
    setLineDash: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    set fillStyle(val: string) {
      fillStyle = val;
    },
    get fillStyle() {
      return fillStyle;
    },
    strokeStyle: "#ffffff",
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    filter: "none",
    clearRect: () => {
      buffer.data.fill(0);
    },
    fillRect: () => {
      if (seedImage && seedImage.width === width && seedImage.height === height) {
        buffer.data.set(seedImage.data);
      } else {
        for (let i = 0; i < buffer.data.length; i += 4) {
          buffer.data[i] = 20;
          buffer.data[i + 1] = 21;
          buffer.data[i + 2] = 24;
          buffer.data[i + 3] = 255;
        }
      }
    },
    drawImage: (src: unknown) => {
      const srcBuf = (src as { __buffer?: PixelBufferLike })?.__buffer;
      if (srcBuf && srcBuf.data.length === buffer.data.length) {
        buffer.data.set(srcBuf.data);
      } else if (seedImage && seedImage.data.length === buffer.data.length) {
        buffer.data.set(seedImage.data);
      }
    },
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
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
    __buffer: buffer,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;

  return { canvas, buffer };
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  return {
    project,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    clientMode: "browser",
    density: "laptop",
    activeTool: "select",
    zoom: 1,
    fitMode: true,
    compareBefore: false,
    showSafeGuides: false,
    histogram: null,
    loadedImages: new Map(),
    compactDrawer: null,
    selectLayer: () => {},
    setActiveTool: () => {},
    setZoom: () => {},
    zoomFit: () => {},
    toggleCompareBefore: () => {},
    toggleSafeGuides: () => {},
    applyMasterAdjustment: async () => {},
    applyCrop: async () => {},
    setCompactDrawer: () => {},
    setCursorInfo: () => {},
    ...overrides,
  } as unknown as StudioStateController;
}

describe("Issue #404: Photo Camera Raw 明瞭度・かすみ除去・シャープ・ノイズ低減 非破壊スタジオ", () => {
  beforeEach(() => {
    installMockLocalStorage();
    photoProActions.resetPhotoProState();
    photoDetailDehazeActions.resetAllForTests();
  });

  afterEach(() => {
    photoDetailDehazeActions.resetAllForTests();
  });

  it("シナリオ 1 (Dehaze): 白くかすんだ低コントラスト画像（RGB 140..210）に dehaze=+75 を適用すると黒締まりとダイナミックレンジが大きく改善し、負値で霧の演出ができる", () => {
    const foggy = createFoggyWashedOutImage(80, 64);
    const beforeStats = computeLumaStats(foggy.data, foggy.width, foggy.height);
    expect(beforeStats.min).toBeGreaterThanOrEqual(138);
    expect(beforeStats.max).toBeLessThanOrEqual(212);

    const dehazed = applyPhotoDetailDehazeToRgba(foggy.data, foggy.width, foggy.height, {
      ...createDefaultPhotoDetailDehazeSpec(),
      dehaze: 75,
    });
    const afterStats = computeLumaStats(dehazed, foggy.width, foggy.height);

    // 暗部の黒締まり（最小輝度が大幅に低下）＆ダイナミックレンジ・コントラスト拡大
    expect(afterStats.min).toBeLessThan(beforeStats.min - 35);
    expect(afterStats.range).toBeGreaterThan(beforeStats.range + 35);
    expect(afterStats.std).toBeGreaterThan(beforeStats.std * 1.35);

    // 負の dehaze=-60 で霧・もや演出（暗部が持ち上がりコントラストが和らぐ）
    const misty = applyPhotoDetailDehazeToRgba(foggy.data, foggy.width, foggy.height, {
      ...createDefaultPhotoDetailDehazeSpec(),
      dehaze: -60,
    });
    const mistyStats = computeLumaStats(misty, foggy.width, foggy.height);
    expect(mistyStats.min).toBeGreaterThan(beforeStats.min + 20);
    expect(mistyStats.std).toBeLessThan(beforeStats.std * 0.8);
  });

  it("シナリオ 2 (Clarity・Texture・Unsharp Mask): ステップエッジチャートで輪郭コントラストが明確に上昇しつつ、しきい値以下の平坦な空領域はクリーンに維持される", () => {
    const chart = createStepEdgeAndFlatSkyChart(80, 64);
    const midX = 40;
    const edgeRowY = 48;
    const skyRowY = 8;

    const getLuma = (buf: Uint8ClampedArray, x: number, y: number) => {
      const off = (y * chart.width + x) * 4;
      return 0.299 * buf[off] + 0.587 * buf[off + 1] + 0.114 * buf[off + 2];
    };

    const baseEdgeContrast =
      getLuma(chart.data, midX, edgeRowY) - getLuma(chart.data, midX - 1, edgeRowY);
    expect(baseEdgeContrast).toBeCloseTo(72, 1);

    // 1. Clarity=+60: 中間調マイクロコントラストがステップエッジを強調
    const clarityBuf = applyPhotoDetailDehazeToRgba(chart.data, chart.width, chart.height, {
      ...createDefaultPhotoDetailDehazeSpec(),
      clarity: 60,
    });
    const clarityEdgeContrast =
      getLuma(clarityBuf, midX, edgeRowY) - getLuma(clarityBuf, midX - 1, edgeRowY);
    expect(clarityEdgeContrast).toBeGreaterThan(baseEdgeContrast + 15);

    // 2. Unsharp Mask (amount=140, radius=1.2, threshold=4):
    // エッジ勾配は大幅増加する一方、しきい値以下の平坦な空領域は完全無変更（maxAbsDiff === 0）
    const usmBuf = applyPhotoDetailDehazeToRgba(chart.data, chart.width, chart.height, {
      ...createDefaultPhotoDetailDehazeSpec(),
      sharpenAmount: 140,
      sharpenRadius: 1.2,
      sharpenThreshold: 4,
    });
    const usmEdgeContrast = getLuma(usmBuf, midX, edgeRowY) - getLuma(usmBuf, midX - 1, edgeRowY);
    expect(usmEdgeContrast).toBeGreaterThan(baseEdgeContrast + 25);

    let skyMaxDiff = 0;
    for (let x = 8; x < chart.width - 8; x += 1) {
      const off = (skyRowY * chart.width + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        skyMaxDiff = Math.max(skyMaxDiff, Math.abs(usmBuf[off + c] - chart.data[off + c]));
      }
    }
    expect(skyMaxDiff).toBe(0);

    // 3. Texture=+55 はエッジ強調、Texture=-55 は軟化（肌質感スムージング）
    const texPos = applyPhotoDetailDehazeToRgba(chart.data, chart.width, chart.height, {
      ...createDefaultPhotoDetailDehazeSpec(),
      texture: 55,
    });
    const texNeg = applyPhotoDetailDehazeToRgba(chart.data, chart.width, chart.height, {
      ...createDefaultPhotoDetailDehazeSpec(),
      texture: -55,
    });
    const texPosContrast = getLuma(texPos, midX, edgeRowY) - getLuma(texPos, midX - 1, edgeRowY);
    const texNegContrast = getLuma(texNeg, midX, edgeRowY) - getLuma(texNeg, midX - 1, edgeRowY);
    expect(texPosContrast).toBeGreaterThan(baseEdgeContrast + 10);
    expect(texNegContrast).toBeLessThan(baseEdgeContrast - 10);
  });

  it("シナリオ 3 (Noise Reduction): 市松・ごま塩ノイズ＋カラーノイズ混入パッチに対し lumaNR=80 & chromaNR=85 で輝度・色ノイズ標準偏差が 40% 以上低減される", () => {
    const noisy = createNoisySpecklePatch(64, 64);
    const beforeLumaStd = computeLumaStats(noisy.data, noisy.width, noisy.height).std;
    const beforeChromaStd = computeChromaSpeckleStd(noisy.data, noisy.width, noisy.height);

    expect(beforeLumaStd).toBeGreaterThan(20);
    expect(beforeChromaStd).toBeGreaterThan(10);

    const denoised = applyPhotoDetailDehazeToRgba(noisy.data, noisy.width, noisy.height, {
      ...createDefaultPhotoDetailDehazeSpec(),
      lumaNoiseReduction: 80,
      chromaNoiseReduction: 85,
    });
    const afterLumaStd = computeLumaStats(denoised, noisy.width, noisy.height).std;
    const afterChromaStd = computeChromaSpeckleStd(denoised, noisy.width, noisy.height);

    const lumaReductionRatio = 1 - afterLumaStd / beforeLumaStd;
    const chromaReductionRatio = 1 - afterChromaStd / beforeChromaStd;

    expect(lumaReductionRatio).toBeGreaterThanOrEqual(0.4);
    expect(chromaReductionRatio).toBeGreaterThanOrEqual(0.4);
  });

  it("シナリオ 4 (Bit-Identical Restore): 無効化・元画像と比較・全パラメータ0・bypassAdjustment・reset() で元ピクセルがビット同一復元される (maxAbsDiff === 0)", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "DetailDehaze_Scenario_404",
      canvas: { width: 80, height: 64, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "霧の風景.png",
      kind: "image",
      sourcePath: "/samples/foggy_landscape.png",
    });
    const layerId = project.layers[0].id;
    const seedPhoto = createFoggyWashedOutImage(80, 64);

    // 1. 直接エンジン fast-path 検証
    const neutralOut = applyPhotoDetailDehazeToRgba(
      seedPhoto.data,
      seedPhoto.width,
      seedPhoto.height,
      createDefaultPhotoDetailDehazeSpec(),
    );
    expect(maxAbsBufferDiff(neutralOut, seedPhoto.data)).toBe(0);

    const disabledOut = applyPhotoDetailDehazeToRgba(
      seedPhoto.data,
      seedPhoto.width,
      seedPhoto.height,
      {
        ...createPhotoDetailSpecFromPreset("landscape_dehaze"),
        enabled: false,
      },
    );
    expect(maxAbsBufferDiff(disabledOut, seedPhoto.data)).toBe(0);

    // 2. renderPhotoProToCanvas（ライブプレビュー＋PNG書き出し共通経路）でのビット同一復元検証
    const renderWithCurrentStore = (bypassAdjustment = false) => {
      const target = createRasterMockCanvas(80, 64, seedPhoto);
      renderPhotoProToCanvas(target.canvas, project, new Map(), {
        bypassAdjustment,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
        activeLayerId: layerId,
        createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, seedPhoto).canvas,
      });
      return target.buffer;
    };

    const baselineBuf = renderWithCurrentStore();

    // プリセット適用 → 実ピクセルが明確に変化
    photoDetailDehazeActions.applyPreset(layerId, "landscape_dehaze", project.id);
    const activeBuf = renderWithCurrentStore();
    expect(maxAbsBufferDiff(activeBuf.data, baselineBuf.data)).toBeGreaterThan(20);

    // bypassAdjustment=true（比較Before側）→ ビット同一
    expect(maxAbsBufferDiff(renderWithCurrentStore(true).data, baselineBuf.data)).toBe(0);

    // showBeforeOriginal=true（元画像と比較）→ ビット同一
    photoDetailDehazeActions.setShowBeforeOriginal(layerId, true, project.id);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, baselineBuf.data)).toBe(0);

    // showBeforeOriginal=false へ戻すと適用結果が完全復帰
    photoDetailDehazeActions.setShowBeforeOriginal(layerId, false, project.id);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, activeBuf.data)).toBe(0);

    // enabled=false（一時無効）→ ビット同一
    photoDetailDehazeActions.toggleEnabled(layerId, project.id);
    expect(
      resolveLayerPhotoDetailDehaze(getPhotoDetailDehazeState(), layerId, project.id).enabled,
    ).toBe(false);
    expect(
      hasActivePhotoDetailDehaze(
        resolveLayerPhotoDetailDehaze(getPhotoDetailDehazeState(), layerId, project.id),
      ),
    ).toBe(false);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, baselineBuf.data)).toBe(0);

    // スライダー変更で自動有効化される
    photoDetailDehazeActions.updateParams(layerId, { clarity: 42 }, project.id);
    const autoEnabledSpec = resolveLayerPhotoDetailDehaze(
      getPhotoDetailDehazeState(),
      layerId,
      project.id,
    );
    expect(autoEnabledSpec.enabled).toBe(true);
    expect(autoEnabledSpec.presetId).toBe("custom");
    expect(autoEnabledSpec.clarity).toBe(42);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, baselineBuf.data)).toBeGreaterThan(15);

    // reset() → ビット同一復元
    photoDetailDehazeActions.reset(layerId, project.id);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, baselineBuf.data)).toBe(0);
  });

  it("シナリオ 5 (Store 永続化・5種プリセット・日本語 UI・初期折りたたみ <details>): localStorage 永続化・参照安定性・5プリセット差分・日本語ラベルを検証する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "DetailDehaze_UI_404",
      canvas: { width: 80, height: 64, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "商品撮影.png",
      kind: "image",
      sourcePath: "/samples/product.png",
    });
    const layerId = project.layers[0].id;

    // 1. 5種プリセットがすべて個別のパラメータと実ピクセル結果を生成する
    expect(PHOTO_DETAIL_PRESETS).toHaveLength(5);
    const seed = createFoggyWashedOutImage(64, 48);
    const presetOutputs = new Map<string, Uint8ClampedArray>();
    for (const preset of PHOTO_DETAIL_PRESETS) {
      const applied = photoDetailDehazeActions.applyPreset(layerId, preset.id, project.id);
      expect(applied.enabled).toBe(true);
      expect(applied.presetId).toBe(preset.id);
      const out = applyPhotoDetailDehazeToRgba(seed.data, seed.width, seed.height, applied);
      expect(maxAbsBufferDiff(out, seed.data)).toBeGreaterThan(0);
      presetOutputs.set(preset.id, out);
    }
    const landscapeOut = presetOutputs.get("landscape_dehaze");
    const portraitOut = presetOutputs.get("portrait_soft_skin");
    const productOut = presetOutputs.get("product_crisp_sharp");
    const lowlightOut = presetOutputs.get("lowlight_denoise");
    expect(landscapeOut).toBeDefined();
    expect(portraitOut).toBeDefined();
    expect(productOut).toBeDefined();
    expect(lowlightOut).toBeDefined();
    if (landscapeOut && portraitOut) {
      expect(maxAbsBufferDiff(landscapeOut, portraitOut)).toBeGreaterThan(10);
    }
    if (productOut && lowlightOut) {
      expect(maxAbsBufferDiff(productOut, lowlightOut)).toBeGreaterThan(5);
    }

    // 2. 参照安定性 + localStorage 永続化復元（projectId::layerId キー）
    photoDetailDehazeActions.updateParams(
      layerId,
      { dehaze: 35, clarity: 25, sharpenAmount: 85, lumaNoiseReduction: 18 },
      project.id,
    );
    const snap1 = getPhotoDetailDehazeState();
    const snap2 = getPhotoDetailDehazeState();
    expect(snap1).toBe(snap2);
    const map1 = resolveProjectPhotoDetailDehazeMap(snap1, project.id);
    const map2 = resolveProjectPhotoDetailDehazeMap(snap2, project.id);
    expect(map1).toBe(map2);
    expect(globalThis.localStorage.getItem(PHOTO_DETAIL_DEHAZE_STORAGE_KEY)).toContain(
      `${project.id}::${layerId}`,
    );

    photoDetailDehazeActions.reloadFromStorage();
    const reloaded = resolveLayerPhotoDetailDehaze(
      getPhotoDetailDehazeState(),
      layerId,
      project.id,
    );
    expect(reloaded.dehaze).toBe(35);
    expect(reloaded.clarity).toBe(25);
    expect(reloaded.sharpenAmount).toBe(85);
    expect(reloaded.lumaNoiseReduction).toBe(18);

    // 3. PhotoInspector カテゴリ不変条件＆初期折りたたみ <details open={false}> 検証
    expect(PHOTO_INSPECTOR_CATEGORIES).toHaveLength(4);
    const studio = buildMockStudioController(project, {
      selectedLayerId: layerId,
      density: "laptop",
    });
    const inspectorHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    const detailsTag = inspectorHtml.match(
      /<details[^>]*data-testid="photo-inspector-detail-dehaze-section"[^>]*>/,
    );
    expect(detailsTag).not.toBeNull();
    expect(detailsTag?.[0]).not.toContain(" open");
    expect(inspectorHtml).toContain("明瞭度・かすみ除去・シャープ・ノイズ低減");

    // 4. PhotoDetailDehazePanel 純日本語ラベル＆5種プリセット名検証
    const panelHtml = renderToStaticMarkup(
      createElement(PhotoDetailDehazePanel, {
        spec: reloaded,
        layerName: project.layers[0].name,
        onUpdateParams: () => {},
        onApplyPreset: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onReset: () => {},
      }),
    );
    for (const label of [
      "かすみ除去",
      "明瞭度",
      "テクスチャ",
      "シャープ適用量",
      "シャープ半径",
      "しきい値",
      "輝度ノイズ低減",
      "カラーノイズ低減",
      "風景くっきり・かすみ除去",
      "人物・柔らかな肌質感",
      "商品・3D鮮鋭シャープ",
      "暗所高感度ノイズ低減",
      "サムネイル明瞭ポップ",
      "元画像と比較",
      "初期値に戻す",
    ]) {
      expect(panelHtml).toContain(label);
    }
  });
});
