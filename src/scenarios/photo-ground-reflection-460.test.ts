import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { GroundReflectionPanel } from "../features/photo/GroundReflectionPanel";
import {
  applyGroundReflectionPreset,
  applyGroundShadowAndReflectionToImageData,
  createDefaultGroundReflectionConfig,
  detectOpaqueContentBounds,
  GROUND_REFLECTION_PRESETS,
  type GroundReflectionConfig,
  hasActiveGroundReflection,
  isDefaultGroundReflectionConfig,
  normalizeGroundReflectionConfig,
  resetGroundReflectionConfig,
  toggleGroundReflectionBypass,
  toggleGroundReflectionEnabled,
  updateGroundReflectionParams,
} from "../features/photo/groundReflectionEngine";
import type { PenCutoutConfig } from "../features/photo/penCutoutEngine";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  PHOTO_GROUND_REFLECTION_STORAGE_KEY,
  photoProActions,
  resolveLayerGroundReflection,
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
 * Builds a transparent canvas containing a 2-tone colored product block in the upper half:
 * - Upper band (y in [12..25]): vivid sky-blue (40, 140, 240)
 * - Lower band (y in [26..40]): vivid coral-red (235, 65, 55)
 * The distinct top/bottom colors verify true vertical mirror inversion in floor reflections.
 */
function createCutoutProductCanvas(width = 96, height = 96): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 12; y <= 40; y += 1) {
    const isLowerBand = y >= 26;
    for (let x = 28; x <= 68; x += 1) {
      const idx = (y * width + x) * 4;
      data[idx] = isLowerBand ? 235 : 40;
      data[idx + 1] = isLowerBand ? 65 : 140;
      data[idx + 2] = isLowerBand ? 55 : 240;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function createSolidStudioPhoto(width = 96, height = 96): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      data[idx] = y < height * 0.3 ? 50 : 230;
      data[idx + 1] = y < height * 0.3 ? 160 : 85;
      data[idx + 2] = y < height * 0.3 ? 235 : 65;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function samplePixel(buf: PixelBufferLike, x: number, y: number): [number, number, number, number] {
  const idx = (y * buf.width + x) * 4;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2], buf.data[idx + 3]];
}

function computeAlphaWeightedCentroidX(buf: PixelBufferLike, startY: number, endY: number): number {
  let sumX = 0;
  let sumA = 0;
  for (let y = startY; y <= endY; y += 1) {
    for (let x = 0; x < buf.width; x += 1) {
      const a = buf.data[(y * buf.width + x) * 4 + 3];
      if (a > 0) {
        sumX += x * a;
        sumA += a;
      }
    }
  }
  return sumA > 0 ? sumX / sumA : -1;
}

function createRasterMockCanvas(
  width: number,
  height: number,
  seedBuffer: PixelBufferLike,
  transparentBackground = true,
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
        return;
      }
      if (seedBuffer.width === width && seedBuffer.height === height) {
        buffer.data.set(seedBuffer.data);
      }
    },
    strokeRect: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    roundRect: () => {},
    fill: () => {},
    stroke: () => {},
    clip: () => {},
    fillText: () => {},
    strokeText: () => {},
    measureText: () => ({ width: 20 }),
    drawImage: (source: unknown) => {
      const mockSource = source as { __buffer?: PixelBufferLike };
      if (mockSource?.__buffer) {
        compositeOver(mockSource.__buffer.data, ctx.globalAlpha);
      }
    },
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: w,
      height: h,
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
  } as unknown as HTMLCanvasElement & { __buffer: PixelBufferLike };

  return { canvas, buffer };
}

function createMockStudio(project: ProjectSnapshotDto_Serialize): StudioStateController {
  return {
    project,
    selectedLayerId: project.layers[0]?.id ?? null,
    activeWorkspace: "photo",
    clientMode: "browser",
    loadedImages: new Map(),
    isDirty: false,
    statusMessage: "",
    lastError: null,
    lastExportSummary: null,
    timeline: null,
  } as unknown as StudioStateController;
}

describe("Issue #460: Photo Studio Non-Destructive Ground Cast Shadow & Glossy Floor Mirror Reflection", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = installMockLocalStorage();
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  afterEach(() => {
    photoProActions.resetPhotoProState({ clearStorage: true });
    storage.clear();
  });

  it("generates real perspective dark cast shadow below maxY while keeping foreground pixels crisp and exact", () => {
    const src = createCutoutProductCanvas(96, 96);
    const bounds = detectOpaqueContentBounds(src.data, src.width, src.height);
    expect(bounds).not.toBeNull();
    expect(bounds?.minX).toBe(28);
    expect(bounds?.maxX).toBe(68);
    expect(bounds?.minY).toBe(12);
    expect(bounds?.maxY).toBe(40);

    const shadowOnlyConfig: GroundReflectionConfig = {
      ...createDefaultGroundReflectionConfig(),
      enabled: true,
      bypassed: false,
      shadowEnabled: true,
      shadowOpacity: 0.65,
      shadowSkewDeg: 32,
      shadowScaleY: 0.55,
      shadowBlurPx: 4,
      contactTightness: 0.75,
      shadowColorHex: "#090d16",
      groundOffsetPx: 0,
      reflectionEnabled: false,
    };

    const rendered = applyGroundShadowAndReflectionToImageData(src, shadowOnlyConfig);

    // 1. Original foreground pixels inside [28..68, 12..40] must remain 100% bit-exact untouched!
    let foregroundMaxDiff = 0;
    for (let y = 12; y <= 40; y += 1) {
      for (let x = 28; x <= 68; x += 1) {
        const idx = (y * src.width + x) * 4;
        for (let c = 0; c < 4; c += 1) {
          foregroundMaxDiff = Math.max(
            foregroundMaxDiff,
            Math.abs(rendered.data[idx + c] - src.data[idx + c]),
          );
        }
      }
    }
    expect(foregroundMaxDiff).toBe(0);

    // 2. Pixels below maxY (y > 40) must contain dark cast shadow pixels (alpha > 0, dark RGB)
    let shadowPixelsBelow = 0;
    let avgShadowLuma = 0;
    for (let y = 41; y < 70; y += 1) {
      for (let x = 0; x < src.width; x += 1) {
        const [r, g, b, a] = samplePixel(rendered, x, y);
        if (a > 10) {
          shadowPixelsBelow += 1;
          avgShadowLuma += 0.299 * r + 0.587 * g + 0.114 * b;
        }
      }
    }
    expect(shadowPixelsBelow).toBeGreaterThan(150);
    avgShadowLuma /= shadowPixelsBelow;
    expect(avgShadowLuma).toBeLessThan(30);

    // 3. Positive vs Negative skew angle must slant the cast shadow in opposite horizontal directions
    const leftSlant = applyGroundShadowAndReflectionToImageData(src, {
      ...shadowOnlyConfig,
      shadowSkewDeg: -42,
    });
    const rightSlant = applyGroundShadowAndReflectionToImageData(src, {
      ...shadowOnlyConfig,
      shadowSkewDeg: 42,
    });
    const leftCentroidX = computeAlphaWeightedCentroidX(leftSlant, 45, 65);
    const rightCentroidX = computeAlphaWeightedCentroidX(rightSlant, 45, 65);
    expect(rightCentroidX - leftCentroidX).toBeGreaterThan(14);
  });

  it("generates vertically mirrored colored floor reflection below maxY with monotonically decaying alpha", () => {
    const src = createCutoutProductCanvas(96, 96);

    const reflectionOnlyConfig: GroundReflectionConfig = {
      ...createDefaultGroundReflectionConfig(),
      enabled: true,
      bypassed: false,
      shadowEnabled: false,
      reflectionEnabled: true,
      reflectionOpacity: 0.75,
      reflectionHeightRatio: 0.9,
      reflectionFadeCurve: 1.4,
      reflectionBlurPx: 3,
      reflectionGapPx: 1,
    };

    const rendered = applyGroundShadowAndReflectionToImageData(src, reflectionOnlyConfig);

    // 1. Foreground pixels stay bit-exact untouched
    for (let y = 12; y <= 40; y += 1) {
      for (let x = 28; x <= 68; x += 1) {
        const [r0, g0, b0, a0] = samplePixel(src, x, y);
        const [r1, g1, b1, a1] = samplePixel(rendered, x, y);
        expect([r1, g1, b1, a1]).toEqual([r0, g0, b0, a0]);
      }
    }

    // 2. Vertical mirroring check along center column x = 48:
    //    Near base (y = 43) should reflect the coral-red lower band (R >> B),
    //    while deeper down (y = 60) should reflect the sky-blue upper band (B >> R)!
    const nearBase = samplePixel(rendered, 48, 43);
    const deeperDown = samplePixel(rendered, 48, 60);
    expect(nearBase[3]).toBeGreaterThan(80);
    expect(nearBase[0]).toBeGreaterThan(nearBase[2] + 80); // Red-dominant reflection of bottom band
    expect(deeperDown[3]).toBeGreaterThan(5);
    expect(deeperDown[2]).toBeGreaterThan(deeperDown[0] + 80); // Blue-dominant reflection of top band

    // 3. Monotonically decaying alpha down the center column from reflStartY downward
    const centerAlphas: number[] = [];
    for (let y = 41; y <= 68; y += 1) {
      centerAlphas.push(samplePixel(rendered, 48, y)[3]);
    }
    expect(centerAlphas[0]).toBeGreaterThan(centerAlphas[centerAlphas.length - 1]);
    for (let i = 1; i < centerAlphas.length; i += 1) {
      expect(centerAlphas[i]).toBeLessThanOrEqual(centerAlphas[i - 1]);
    }
  });

  it("restores exact baseline pixel bytes on Bypass, Disable, and Reset, and renders 5 distinct presets", () => {
    const src = createCutoutProductCanvas(96, 96);
    const baselineHash = hashRgbaBuffer(src.data);

    // All 5 built-in presets produce distinct real pixel renders different from baseline
    expect(GROUND_REFLECTION_PRESETS).toHaveLength(5);
    const presetHashes = new Set<string>();
    for (const preset of GROUND_REFLECTION_PRESETS) {
      const presetCfg = applyGroundReflectionPreset(preset.id);
      expect(hasActiveGroundReflection(presetCfg)).toBe(true);
      const out = applyGroundShadowAndReflectionToImageData(src, presetCfg);
      const h = hashRgbaBuffer(out.data);
      expect(h).not.toBe(baselineHash);
      presetHashes.add(h);
    }
    expect(presetHashes.size).toBe(5);

    // Bypass restores exact baseline pixels
    const studioCfg = applyGroundReflectionPreset("studio_product");
    const bypassedCfg = toggleGroundReflectionBypass(studioCfg);
    expect(hasActiveGroundReflection(bypassedCfg)).toBe(false);
    const bypassedOut = applyGroundShadowAndReflectionToImageData(src, bypassedCfg);
    expect(maxAbsBufferDiff(bypassedOut.data, src.data)).toBe(0);

    // Disabled restores exact baseline pixels
    const disabledCfg = toggleGroundReflectionEnabled(studioCfg);
    expect(hasActiveGroundReflection(disabledCfg)).toBe(false);
    const disabledOut = applyGroundShadowAndReflectionToImageData(src, disabledCfg);
    expect(maxAbsBufferDiff(disabledOut.data, src.data)).toBe(0);

    // Reset restores default config & exact baseline pixels
    const resetCfg = resetGroundReflectionConfig();
    expect(isDefaultGroundReflectionConfig(resetCfg)).toBe(true);
    const resetOut = applyGroundShadowAndReflectionToImageData(src, resetCfg);
    expect(maxAbsBufferDiff(resetOut.data, src.data)).toBe(0);

    // Parameter clamping & normalization guardrails
    const clamped = normalizeGroundReflectionConfig({
      enabled: true,
      shadowSkewDeg: 999,
      shadowScaleY: -5,
      shadowBlurPx: 120,
      reflectionFadeCurve: 99,
      shadowColorHex: "not-a-color",
    });
    expect(clamped.shadowSkewDeg).toBe(65);
    expect(clamped.shadowScaleY).toBe(0.1);
    expect(clamped.shadowBlurPx).toBe(40);
    expect(clamped.reflectionFadeCurve).toBe(3);
    expect(clamped.shadowColorHex).toBe("#090d16");
  });

  it("integrates into photoProStore + photoProRenderer AFTER penCutout with identical live preview & export pixels", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "Ground Reflection E2E",
      canvas: { width: 96, height: 96, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: created.id,
      name: "商品写真",
      kind: "image",
      sourcePath: "/samples/product.png",
    });
    const layerId = project.layers[project.layers.length - 1].id;

    // 1. Cut out the upper-center product region via Pen Cutout (#447)
    const upperProductCutout: PenCutoutConfig = {
      enabled: true,
      bypassed: false,
      closed: true,
      curveMode: "polygon",
      featherPx: 0,
      expandPx: 0,
      invert: false,
      showPathOverlay: false,
      presetId: null,
      points: [
        { id: "p1", x: 0.3, y: 0.12 },
        { id: "p2", x: 0.7, y: 0.12 },
        { id: "p3", x: 0.7, y: 0.44 },
        { id: "p4", x: 0.3, y: 0.44 },
      ],
    };
    photoProActions.setLayerPenCutout(layerId, upperProductCutout, project.id);

    const solidPhoto = createSolidStudioPhoto(96, 96);

    // Render baseline (Pen Cutout ONLY, no Ground Reflection yet)
    const baselineMock = createRasterMockCanvas(96, 96, solidPhoto, true);
    renderPhotoProToCanvas(baselineMock.canvas, project, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: layerId,
      strokes: [],
      createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, solidPhoto, true).canvas,
    });
    // Below y = 48 must be fully transparent before enabling ground reflection
    expect(samplePixel(baselineMock.buffer, 48, 52)[3]).toBe(0);

    // 2. Apply Glossy Table preset via photoProStore (persists to localStorage!)
    const applied = photoProActions.applyLayerGroundReflectionPreset(
      layerId,
      "glossy_table",
      project.id,
    );
    expect(applied.presetId).toBe("glossy_table");
    expect(storage.getItem(PHOTO_GROUND_REFLECTION_STORAGE_KEY)).toContain("glossy_table");

    // Verify storage hydration restores exact config
    photoProActions.hydrateGroundReflectionFromStorage();
    const resolved = resolveLayerGroundReflection(getPhotoProState(), layerId, project.id);
    expect(resolved.presetId).toBe("glossy_table");
    expect(resolved.reflectionEnabled).toBe(true);

    // 3. Render Live Preview (explicit layerGroundReflection) AND Export Path (store auto-resolve)
    const liveMock = createRasterMockCanvas(96, 96, solidPhoto, true);
    renderPhotoProToCanvas(liveMock.canvas, project, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      layerGroundReflection: { [layerId]: resolved },
      activeLayerId: layerId,
      strokes: [],
      createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, solidPhoto, true).canvas,
    });

    const exportMock = createRasterMockCanvas(96, 96, solidPhoto, true);
    renderPhotoProToCanvas(exportMock.canvas, project, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: layerId,
      strokes: [],
      createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, solidPhoto, true).canvas,
    });

    // Live preview and export must be 100% pixel-identical!
    expect(maxAbsBufferDiff(liveMock.buffer.data, exportMock.buffer.data)).toBe(0);
    // Ground shadow + mirror reflection must now appear below the cut-out product!
    expect(samplePixel(liveMock.buffer, 48, 48)[3]).toBeGreaterThan(40);
    expect(hashRgbaBuffer(liveMock.buffer.data)).not.toBe(hashRgbaBuffer(baselineMock.buffer.data));

    // 4. Bypass via store restores exact baseline pixels
    photoProActions.toggleLayerGroundReflectionBypass(layerId, project.id);
    const bypassedMock = createRasterMockCanvas(96, 96, solidPhoto, true);
    renderPhotoProToCanvas(bypassedMock.canvas, project, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: layerId,
      strokes: [],
      createOffscreenCanvas: (w, h) => createRasterMockCanvas(w, h, solidPhoto, true).canvas,
    });
    expect(maxAbsBufferDiff(bypassedMock.buffer.data, baselineMock.buffer.data)).toBe(0);

    // 5. Reset via store restores exact default state
    const reset = photoProActions.resetLayerGroundReflection(layerId, project.id);
    expect(isDefaultGroundReflectionConfig(reset)).toBe(true);
    expect(
      isDefaultGroundReflectionConfig(
        resolveLayerGroundReflection(getPhotoProState(), layerId, project.id),
      ),
    ).toBe(true);
  });

  it("renders collapsed by default inside PhotoInspector 効果・変形 category and exposes all Japanese presets & controls", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "Inspector Ground Reflection UI",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: created.id,
      name: "商品レイヤー",
      kind: "image",
      sourcePath: "/samples/product.png",
    });
    const studio = createMockStudio(project);

    // Default state in PhotoInspector effects category: collapsed (<details> without open attribute)
    const collapsedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio,
        initialOpenSection: "layerStyles",
      }),
    );
    expect(collapsedHtml).toContain('data-testid="photo-inspector-ground-reflection-section"');
    expect(collapsedHtml).toContain("接地影・床面リフレクション");
    expect(collapsedHtml).not.toMatch(
      /<details[^>]*data-testid="photo-inspector-ground-reflection-section"[^>]*\bopen\b/,
    );

    // Expanded panel renders all 5 Japanese presets, Shadow & Reflection controls, Compare & Reset
    const customConfig = updateGroundReflectionParams(
      applyGroundReflectionPreset("studio_product"),
      {
        shadowSkewDeg: 35,
      },
    );
    const panelHtml = renderToStaticMarkup(
      createElement(GroundReflectionPanel, {
        config: customConfig,
        layerName: "商品レイヤー",
        onChange: () => {},
      }),
    );
    expect(panelHtml).toContain("スタジオ商品撮影");
    expect(panelHtml).toContain("艶ありテーブル反射");
    expect(panelHtml).toContain("斜めロングシャドウ");
    expect(panelHtml).toContain("足元ソフト接地影のみ");
    expect(panelHtml).toContain("ネオン床反射");
    expect(panelHtml).toContain("影の傾き（角度）");
    expect(panelHtml).toContain("反射フェード高さ");
    expect(panelHtml).toContain("元画像と比較");
    expect(panelHtml).toContain("リセット");
  });
});
