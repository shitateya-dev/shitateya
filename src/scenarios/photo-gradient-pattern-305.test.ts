import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { GradientPatternPanel } from "../features/photo/GradientPatternPanel";
import {
  addGradientStop,
  applyGradientPatternToImageData,
  applyGradientPatternToRgbaBuffer,
  applyGradientPreset,
  applyPatternPreset,
  createDefaultLayerGradientPatternConfig,
  detectActiveGradientPreset,
  detectActivePatternPreset,
  GRADIENT_FILL_KINDS,
  GRADIENT_FILL_PRESETS,
  GRADIENT_PATTERN_BLEND_MODES,
  hasActiveGradientPattern,
  type LayerGradientPatternConfig,
  normalizeLayerGradientPatternConfig,
  PATTERN_FILL_PRESETS,
  removeGradientStop,
  renderGradientPatternOverlayToCanvas,
  updateGradientStop,
} from "../features/photo/gradientPatternEngine";
import {
  getGradientPatternState,
  gradientPatternActions,
  hasActiveGradientPatternForLayer,
  PHOTO_GRADIENT_PATTERN_STORAGE_KEY,
  resolveLayerGradientPattern,
} from "../features/photo/gradientPatternStore";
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

function createSolidBuffer(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  return data;
}

function createHalfAlphaBuffer(width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const isRightHalf = x >= width / 2;
      data[idx] = isRightHalf ? 128 : 0;
      data[idx + 1] = isRightHalf ? 128 : 0;
      data[idx + 2] = isRightHalf ? 128 : 0;
      data[idx + 3] = isRightHalf ? 255 : 0;
    }
  }
  return data;
}

function buffersDiffer(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return true;
  }
  return false;
}

function countDifferentPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      diff += 1;
    }
  }
  return diff;
}

interface MockCanvasHandle {
  canvas: HTMLCanvasElement;
  buffer: PixelBufferLike;
}

const IMAGE_BUFFER_SYMBOL = Symbol("gradientPatternMockImageBuffer");

function createMockImageFromBuffer(buf: PixelBufferLike): HTMLImageElement {
  return {
    complete: true,
    naturalWidth: buf.width,
    naturalHeight: buf.height,
    width: buf.width,
    height: buf.height,
    [IMAGE_BUFFER_SYMBOL]: buf,
  } as unknown as HTMLImageElement;
}

function createPixelBackedCanvas(width: number, height: number): MockCanvasHandle {
  const buffer: PixelBufferLike = {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };

  let currentAlpha = 1;
  const ctx = {
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      currentAlpha = v;
    },
    globalCompositeOperation: "source-over",
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    font: "12px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    save: () => {},
    restore: () => {},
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
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    fillText: () => {},
    strokeText: () => {},
    clearRect: () => {
      buffer.data.fill(0);
    },
    fillRect: () => {
      const fill = String(ctx.fillStyle);
      if (fill.startsWith("#") && fill.length === 7) {
        const r = Number.parseInt(fill.slice(1, 3), 16);
        const g = Number.parseInt(fill.slice(3, 5), 16);
        const b = Number.parseInt(fill.slice(5, 7), 16);
        for (let i = 0; i < buffer.data.length; i += 4) {
          buffer.data[i] = r;
          buffer.data[i + 1] = g;
          buffer.data[i + 2] = b;
          buffer.data[i + 3] = 255;
        }
      }
    },
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    drawImage: (src: unknown) => {
      const imgBuf = (src as Record<symbol, PixelBufferLike | undefined>)?.[IMAGE_BUFFER_SYMBOL];
      const srcBuf = imgBuf ?? (src as { __buffer?: PixelBufferLike })?.__buffer;
      if (!srcBuf) return;
      const len = Math.min(buffer.data.length, srcBuf.data.length);
      for (let i = 0; i < len; i += 4) {
        const srcA = (srcBuf.data[i + 3] / 255) * currentAlpha;
        if (srcA <= 0) continue;
        const dstA = buffer.data[i + 3] / 255;
        const outA = srcA + dstA * (1 - srcA);
        if (outA <= 0) continue;
        buffer.data[i] = Math.round(
          (srcBuf.data[i] * srcA + buffer.data[i] * dstA * (1 - srcA)) / outA,
        );
        buffer.data[i + 1] = Math.round(
          (srcBuf.data[i + 1] * srcA + buffer.data[i + 1] * dstA * (1 - srcA)) / outA,
        );
        buffer.data[i + 2] = Math.round(
          (srcBuf.data[i + 2] * srcA + buffer.data[i + 2] * dstA * (1 - srcA)) / outA,
        );
        buffer.data[i + 3] = Math.round(outA * 255);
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
    selectedLayerId: project.layers[0]?.id ?? null,
    clientMode: "browser",
    density: "laptop",
    activeTool: "select",
    zoom: 1,
    compareBefore: false,
    showSafeGuides: false,
    histogram: null,
    loadedImages: new Map(),
    compactDrawer: null,
    selectLayer: () => {},
    setActiveTool: () => {},
    setZoom: () => {},
    toggleCompareBefore: () => {},
    toggleSafeGuides: () => {},
    applyMasterAdjustment: async () => {},
    applyCrop: async () => {},
    setCompactDrawer: () => {},
    ...overrides,
  } as unknown as StudioStateController;
}

describe("Issue #305: Photoshop級 非破壊グラデーション＆模様パターン塗りつぶしスタジオ", () => {
  beforeEach(() => {
    installMockLocalStorage();
    gradientPatternActions.resetStore({ clearStorage: true });
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  afterEach(() => {
    gradientPatternActions.resetStore({ clearStorage: true });
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  it("シナリオ 1: 線形・放射・角度グラデーションと6種定番プリセット・多色中継点編集・反転・描画モードが実画素へ反映され、無効化で完全復元される", () => {
    const width = 48;
    const height = 48;
    const baseRgba = createSolidBuffer(width, height, 120, 120, 120, 255);

    // 1. 6種定番プリセットすべてが固有の実画素出力を生成する
    expect(GRADIENT_FILL_PRESETS).toHaveLength(6);
    const presetOutputs: Uint8ClampedArray[] = [];
    for (const preset of GRADIENT_FILL_PRESETS) {
      const cfg = applyGradientPreset(preset.id);
      expect(hasActiveGradientPattern(cfg)).toBe(true);
      expect(detectActiveGradientPreset(cfg.gradient)).toBe(preset.id);
      const rendered = applyGradientPatternToRgbaBuffer(baseRgba, width, height, cfg);
      expect(buffersDiffer(baseRgba, rendered)).toBe(true);
      presetOutputs.push(rendered);
    }
    for (let i = 0; i < presetOutputs.length; i += 1) {
      for (let j = i + 1; j < presetOutputs.length; j += 1) {
        expect(buffersDiffer(presetOutputs[i], presetOutputs[j])).toBe(true);
      }
    }

    // 2. 線形 / 放射 / 角度の3形状が互いに明確に異なる空間グラデーションを生成する
    const sharedStops = [
      { offset: 0, color: "#ff2a5f", opacity: 1 },
      { offset: 0.5, color: "#ffd166", opacity: 1 },
      { offset: 1, color: "#1d4ed8", opacity: 1 },
    ];
    const kindOutputs = GRADIENT_FILL_KINDS.map((kind) => {
      const cfg: LayerGradientPatternConfig = {
        ...createDefaultLayerGradientPatternConfig(),
        gradient: {
          enabled: true,
          kind: kind.id,
          angleDeg: 45,
          scalePercent: 100,
          centerX: 0.5,
          centerY: 0.5,
          opacity: 1,
          blendMode: "normal",
          reverse: false,
          stops: sharedStops,
        },
      };
      return applyGradientPatternToRgbaBuffer(baseRgba, width, height, cfg);
    });
    expect(buffersDiffer(kindOutputs[0], kindOutputs[1])).toBe(true);
    expect(buffersDiffer(kindOutputs[1], kindOutputs[2])).toBe(true);
    expect(buffersDiffer(kindOutputs[0], kindOutputs[2])).toBe(true);

    // 3. 中継点追加（最大5点）・色変更・削除（最小2点）と反転・描画モード変更が画素を更新する
    const baseSunset = applyGradientPreset("sunset_cinema");
    const withFourthStop = {
      ...baseSunset,
      gradient: addGradientStop(baseSunset.gradient),
    };
    expect(withFourthStop.gradient.stops).toHaveLength(4);
    const withFifthStop = {
      ...withFourthStop,
      gradient: addGradientStop(withFourthStop.gradient),
    };
    expect(withFifthStop.gradient.stops).toHaveLength(5);
    // 5点上限を超えない
    expect(addGradientStop(withFifthStop.gradient).stops).toHaveLength(5);

    const editedStop = {
      ...withFifthStop,
      gradient: updateGradientStop(withFifthStop.gradient, 2, { color: "#00ff88", offset: 0.5 }),
    };
    const outOriginal = applyGradientPatternToRgbaBuffer(baseRgba, width, height, baseSunset);
    const outEdited = applyGradientPatternToRgbaBuffer(baseRgba, width, height, editedStop);
    expect(buffersDiffer(outOriginal, outEdited)).toBe(true);

    // 中継点削除は最小2点まで
    let reduced = editedStop.gradient;
    reduced = removeGradientStop(reduced, 1);
    reduced = removeGradientStop(reduced, 1);
    reduced = removeGradientStop(reduced, 1);
    expect(reduced.stops).toHaveLength(2);
    expect(removeGradientStop(reduced, 0).stops).toHaveLength(2);

    // 反転・描画モード・不透明度の差分
    const reversedOut = applyGradientPatternToRgbaBuffer(baseRgba, width, height, {
      ...baseSunset,
      gradient: { ...baseSunset.gradient, reverse: true },
    });
    expect(buffersDiffer(outOriginal, reversedOut)).toBe(true);

    const screenOut = applyGradientPatternToRgbaBuffer(baseRgba, width, height, {
      ...baseSunset,
      gradient: { ...baseSunset.gradient, blendMode: "screen" },
    });
    const multiplyOut = applyGradientPatternToRgbaBuffer(baseRgba, width, height, {
      ...baseSunset,
      gradient: { ...baseSunset.gradient, blendMode: "multiply" },
    });
    expect(buffersDiffer(screenOut, multiplyOut)).toBe(true);

    // 4. レイヤー透過領域 (alpha=0) は保護され、無効化で元画素と1バイトの差もなく一致する
    const halfAlpha = createHalfAlphaBuffer(width, height);
    const maskedOut = applyGradientPatternToRgbaBuffer(halfAlpha, width, height, baseSunset, {
      respectLayerAlpha: true,
    });
    // 左半分は透明のまま保護
    expect(maskedOut[3]).toBe(0);
    // 右半分はグラデーション合成される
    const rightIdx = (Math.floor(height / 2) * width + Math.floor((width * 3) / 4)) * 4;
    expect(maskedOut[rightIdx + 3]).toBe(255);
    expect(
      maskedOut[rightIdx] !== halfAlpha[rightIdx] ||
        maskedOut[rightIdx + 1] !== halfAlpha[rightIdx + 1],
    ).toBe(true);

    const disabledOut = applyGradientPatternToRgbaBuffer(baseRgba, width, height, {
      ...baseSunset,
      gradient: { ...baseSunset.gradient, enabled: false },
    });
    expect(buffersDiffer(baseRgba, disabledOut)).toBe(false);
  });

  it("シナリオ 2: 6種のプロシージャル模様パターン（ドット・斜めストライプ・市松・フィルム粒子・方眼・和モダン格子）すべてが固有画素を描画し、細かさ・角度・背景透過・Canvas2D適用に連動する", () => {
    const width = 64;
    const height = 64;
    const baseRgba = createSolidBuffer(width, height, 110, 120, 130, 255);

    expect(PATTERN_FILL_PRESETS).toHaveLength(6);
    const outputs: Uint8ClampedArray[] = [];
    for (const preset of PATTERN_FILL_PRESETS) {
      const cfg = applyPatternPreset(preset.id);
      expect(detectActivePatternPreset(cfg.pattern)).toBe(preset.id);
      const rendered = applyGradientPatternToRgbaBuffer(baseRgba, width, height, cfg);
      const diffPixels = countDifferentPixels(baseRgba, rendered);
      expect(diffPixels).toBeGreaterThan(200);
      outputs.push(rendered);
    }

    // 6種すべての模様パターンが互いに明確に異なる出力を生成する
    for (let i = 0; i < outputs.length; i += 1) {
      for (let j = i + 1; j < outputs.length; j += 1) {
        expect(buffersDiffer(outputs[i], outputs[j])).toBe(true);
      }
    }

    // 柄の細かさ・角度・背景色変更が即座に出力画素へ反映される
    const lattice = applyPatternPreset("asanoha_lattice");
    const fineLattice = {
      ...lattice,
      pattern: { ...lattice.pattern, scalePx: 14, angleDeg: 25, backgroundColor: "#111827" },
    };
    const outDefaultLattice = applyGradientPatternToRgbaBuffer(baseRgba, width, height, lattice);
    const outFineLattice = applyGradientPatternToRgbaBuffer(baseRgba, width, height, fineLattice);
    expect(buffersDiffer(outDefaultLattice, outFineLattice)).toBe(true);

    // Canvas2Dヘルパー renderGradientPatternOverlayToCanvas & applyGradientPatternToImageData の動作検証
    const mockCanvas = createPixelBackedCanvas(32, 32);
    const combined = applyPatternPreset("dots", applyGradientPreset("neon_cyber"));
    const appliedToCanvas = renderGradientPatternOverlayToCanvas(mockCanvas.canvas, combined, {
      respectLayerAlpha: false,
    });
    expect(appliedToCanvas).toBe(true);
    expect(mockCanvas.buffer.data[3]).toBeGreaterThan(0);

    const imgData: PixelBufferLike = {
      width: 32,
      height: 32,
      data: createSolidBuffer(32, 32, 100, 100, 100, 255),
    };
    expect(applyGradientPatternToImageData(imgData, combined)).toBe(true);
    expect(buffersDiffer(createSolidBuffer(32, 32, 100, 100, 100, 255), imgData.data)).toBe(true);

    // 不正データの正規化でもクラッシュせず安全な初期値へフォールバックする
    expect(normalizeLayerGradientPatternConfig(null)).toEqual(
      createDefaultLayerGradientPatternConfig(),
    );
  });

  it("シナリオ 3: 専用ストアの参照安定性とプロジェクト・レイヤー別永続化、photoProRendererのライブ非破壊合成、PhotoInspector初期折りたたみ<details>と純日本語UIを検証する", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "GradientPattern_Studio_305",
      canvas: { width: 16, height: 16, fps: 30, backgroundHex: "#141518" },
    });
    const withBg = await client.addLayer({
      projectId: baseProject.id,
      name: "背景写真",
      kind: "image",
      sourcePath: "/samples/bg-305.png",
    });
    const project = await client.addLayer({
      projectId: withBg.id,
      name: "装飾オーバーレイ対象",
      kind: "image",
      sourcePath: "/samples/subject-305.png",
    });

    const bgLayer = project.layers.find((l) => l.name === "背景写真");
    const topLayer = project.layers.find((l) => l.name === "装飾オーバーレイ対象");
    expect(bgLayer).toBeDefined();
    expect(topLayer).toBeDefined();
    if (!bgLayer || !topLayer) return;

    // 1. 参照安定性（useSyncExternalStore の無限ループ防止）
    const snapA = getGradientPatternState();
    const snapB = getGradientPatternState();
    expect(snapA).toBe(snapB);

    // 2. レイヤー・プロジェクト別に適用・永続化され、再読込で完全復元される
    const appliedGrad = gradientPatternActions.applyGradientPreset(
      topLayer.id,
      "thumbnail_crimson_black",
      project.id,
    );
    expect(appliedGrad.gradient.enabled).toBe(true);
    expect(
      hasActiveGradientPatternForLayer(getGradientPatternState(), topLayer.id, project.id),
    ).toBe(true);
    expect(
      hasActiveGradientPatternForLayer(getGradientPatternState(), bgLayer.id, project.id),
    ).toBe(false);
    expect(storage.getItem(PHOTO_GRADIENT_PATTERN_STORAGE_KEY)).not.toBeNull();

    gradientPatternActions.resetStore({ clearStorage: false });
    expect(
      hasActiveGradientPatternForLayer(getGradientPatternState(), topLayer.id, project.id),
    ).toBe(false);
    gradientPatternActions.hydrateFromStorage();
    expect(resolveLayerGradientPattern(getGradientPatternState(), topLayer.id, project.id)).toEqual(
      appliedGrad,
    );

    // 3. photoProRenderer のライブ合成（レイヤー境界・透過マスク維持 + Before/After 比較 + リセット復元）
    const bgBuf: PixelBufferLike = {
      width: 16,
      height: 16,
      data: createSolidBuffer(16, 16, 40, 80, 140, 255),
    };
    const subjectBuf: PixelBufferLike = {
      width: 16,
      height: 16,
      data: createHalfAlphaBuffer(16, 16),
    };
    const loadedImages = new Map<string, HTMLImageElement>([
      ["/samples/bg-305.png", createMockImageFromBuffer(bgBuf)],
      ["/samples/subject-305.png", createMockImageFromBuffer(subjectBuf)],
    ]);

    const liveCanvas = createPixelBackedCanvas(16, 16);
    const hist = renderPhotoProToCanvas(liveCanvas.canvas, project, loadedImages, {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      activeLayerId: topLayer.id,
      createOffscreenCanvas: (w, h) => createPixelBackedCanvas(w, h).canvas,
    });
    expect(hist).not.toBeNull();

    const beforeCanvas = createPixelBackedCanvas(16, 16);
    renderPhotoProToCanvas(beforeCanvas.canvas, project, loadedImages, {
      bypassAdjustment: true,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      activeLayerId: topLayer.id,
      createOffscreenCanvas: (w, h) => createPixelBackedCanvas(w, h).canvas,
    });

    // 左半分（上層が透過領域）は背景写真 (40, 80, 140) のまま保護される
    expect([
      liveCanvas.buffer.data[0],
      liveCanvas.buffer.data[1],
      liveCanvas.buffer.data[2],
    ]).toEqual([40, 80, 140]);
    // 右半分（上層が不透明領域）はサムネ強調赤黒グラデーションが合成され Before と明確に異なる
    const sampleRightIdx = (4 * 16 + 12) * 4;
    expect(liveCanvas.buffer.data[sampleRightIdx]).not.toBe(
      beforeCanvas.buffer.data[sampleRightIdx],
    );

    // リセット後は Before と 1 バイトの差もなく完全一致する
    gradientPatternActions.resetLayerConfig(topLayer.id, project.id);
    const restoredCanvas = createPixelBackedCanvas(16, 16);
    renderPhotoProToCanvas(restoredCanvas.canvas, project, loadedImages, {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      activeLayerId: topLayer.id,
      createOffscreenCanvas: (w, h) => createPixelBackedCanvas(w, h).canvas,
    });
    expect(buffersDiffer(restoredCanvas.buffer.data, beforeCanvas.buffer.data)).toBe(false);

    // 4. PhotoInspector の初期折りたたみ <details> 不変条件と純日本語 UI 検証
    const effectsCat = PHOTO_INSPECTOR_CATEGORIES.find((cat) => cat.id === "effects");
    expect(effectsCat?.sections).toEqual([
      "layerStyles",
      "magicWand",
      "liquify",
      "filters",
      "transform",
    ]);

    const studio = buildMockStudioController(project, {
      selectedLayerId: topLayer.id,
      density: "laptop",
    });
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio,
        initialOpenSection: "layerStyles",
      }),
    );

    // BlendIf の直後に <details data-testid="photo-inspector-gradient-pattern-section"> が初期折りたたみ (open 属性なし) で配置される
    expect(inspectorHtml).toContain('data-testid="photo-inspector-blend-if-subsection"');
    expect(inspectorHtml).toContain('data-testid="photo-inspector-gradient-pattern-section"');
    expect(inspectorHtml).toContain("グラデーション・模様塗りつぶし");
    const detailsTagMatch = inspectorHtml.match(
      /<details[^>]*data-testid="photo-inspector-gradient-pattern-section"[^>]*>/,
    );
    expect(detailsTagMatch).not.toBeNull();
    expect(detailsTagMatch?.[0]).not.toContain(" open");

    // パネル本体の純日本語表記（グラデーションタブ・模様パターンタブ・単一リセット）
    const gradPanelHtml = renderToStaticMarkup(
      createElement(GradientPatternPanel, {
        config: appliedGrad,
        layerName: topLayer.name,
        onChange: () => {},
      }),
    );
    expect(gradPanelHtml).toContain("グラデーション");
    expect(gradPanelHtml).toContain("模様パターン");
    for (const preset of GRADIENT_FILL_PRESETS) {
      expect(gradPanelHtml).toContain(`data-testid="gradient-preset-${preset.id}"`);
      expect(gradPanelHtml).toContain(preset.label);
    }
    for (const kind of GRADIENT_FILL_KINDS) {
      expect(gradPanelHtml).toContain(`data-testid="gradient-kind-${kind.id}"`);
      expect(gradPanelHtml).toContain(`>${kind.label}<`);
    }
    for (const mode of GRADIENT_PATTERN_BLEND_MODES) {
      expect(gradPanelHtml).toContain(`>${mode.label}<`);
    }
    expect(gradPanelHtml).toContain("色の中継点");
    expect(gradPanelHtml).toContain("中継点を追加");
    expect(gradPanelHtml.match(/>リセット</g) ?? []).toHaveLength(1);

    const patConfig = applyPatternPreset("asanoha_lattice");
    const patPanelHtml = renderToStaticMarkup(
      createElement(GradientPatternPanel, {
        config: patConfig,
        layerName: topLayer.name,
        onChange: () => {},
      }),
    );
    for (const preset of PATTERN_FILL_PRESETS) {
      expect(patPanelHtml).toContain(`data-testid="pattern-preset-${preset.id}"`);
      expect(patPanelHtml).toContain(preset.label);
    }
    expect(patPanelHtml).toContain("柄の細かさ");
    expect(patPanelHtml).toContain("模様色");
    expect(patPanelHtml).toContain("透過");
  });
});
