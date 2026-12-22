import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import { photoProActions } from "../features/photo/photoProStore";
import { TextWarpTelopPanel } from "../features/photo/TextWarpTelopPanel";
import {
  applyTelopStylePreset,
  computeTextWarpOffset,
  createDefaultTextWarpTelopConfig,
  hasActiveTextWarp,
  hasActiveTextWarpTelop,
  normalizeTextWarpTelopConfig,
  renderWarpedTelopTextToCanvas,
  TELOP_STYLE_PRESETS,
  TEXT_WARP_KINDS,
  type TextWarpKind,
  type TextWarpStyle,
  warpRgbaBufferWithTextWarp,
  warpTextCanvas2D,
} from "../features/photo/textWarpTelopEngine";
import {
  getTextWarpTelopState,
  hasActiveTextWarpTelopForLayer,
  PHOTO_TEXT_WARP_TELOP_STORAGE_KEY,
  resolveLayerTextWarpTelop,
  textWarpTelopActions,
} from "../features/photo/textWarpTelopStore";
import type {
  ProjectSnapshotDto_Serialize,
  TextLayerSpecDto_Serialize,
} from "../generated/bindings";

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

function hashRgba(data: Uint8ClampedArray): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < data.length; i += 1) {
    h1 ^= data[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 31) + data[i] + i) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}-${h2.toString(16).padStart(8, "0")}`;
}

function buffersEqual(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface MockGradient {
  readonly __isMockGradient: true;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly stops: Array<{ offset: number; color: string }>;
  addColorStop: (offset: number, color: string) => void;
}

function parseHexRgb(hex: string): [number, number, number] {
  const trimmed = hex.trim();
  if (trimmed.startsWith("#") && trimmed.length === 7) {
    return [
      Number.parseInt(trimmed.slice(1, 3), 16),
      Number.parseInt(trimmed.slice(3, 5), 16),
      Number.parseInt(trimmed.slice(5, 7), 16),
    ];
  }
  return [240, 240, 240];
}

function sampleStyleColor(
  style: string | MockGradient,
  px: number,
  py: number,
): [number, number, number] {
  if (typeof style === "string") {
    return parseHexRgb(style);
  }
  if (style.stops.length === 0) return [255, 255, 255];
  if (style.stops.length === 1) return parseHexRgb(style.stops[0].color);

  const dx = style.x1 - style.x0;
  const dy = style.y1 - style.y0;
  const lenSq = dx * dx + dy * dy;
  const tRaw = lenSq > 1e-4 ? ((px - style.x0) * dx + (py - style.y0) * dy) / lenSq : 0.5;
  const t = Math.max(0, Math.min(1, tRaw));
  const sorted = [...style.stops].sort((a, b) => a.offset - b.offset);

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const s0 = sorted[i];
    const s1 = sorted[i + 1];
    if (t >= s0.offset && t <= s1.offset) {
      const span = Math.max(1e-4, s1.offset - s0.offset);
      const f = (t - s0.offset) / span;
      const c0 = parseHexRgb(s0.color);
      const c1 = parseHexRgb(s1.color);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return parseHexRgb(t <= sorted[0].offset ? sorted[0].color : sorted[sorted.length - 1].color);
}

interface MockCanvasHandle {
  canvas: HTMLCanvasElement;
  buffer: PixelBufferLike;
  strokeCalls: Array<{ text: string; color: string; lineWidth: number; shadowColor: string }>;
  fillCalls: Array<{ text: string; isGradient: boolean }>;
}

/**
 * テキスト描画（縁取り幅・グラデーション塗り・ドロップシャドウ）を実ピクセルバッファへ
 * 擬似ラスタライズする軽量モックキャンバス。ワープ変形・袋文字・グラデーションの画素差分を検証する。
 */
function createTextRasterMockCanvas(width: number, height: number): MockCanvasHandle {
  const buffer: PixelBufferLike = {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };
  const strokeCalls: MockCanvasHandle["strokeCalls"] = [];
  const fillCalls: MockCanvasHandle["fillCalls"] = [];

  let currentAlpha = 1;

  const paintRect = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    style: string | MockGradient,
  ) => {
    const minX = Math.max(0, Math.floor(x0));
    const maxX = Math.min(width - 1, Math.ceil(x1));
    const minY = Math.max(0, Math.floor(y0));
    const maxY = Math.min(height - 1, Math.ceil(y1));
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const [r, g, b] = sampleStyleColor(style, px, py);
        const idx = (py * width + px) * 4;
        buffer.data[idx] = r;
        buffer.data[idx + 1] = g;
        buffer.data[idx + 2] = b;
        buffer.data[idx + 3] = Math.round(255 * currentAlpha);
      }
    }
  };

  const ctx = {
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      currentAlpha = v;
    },
    globalCompositeOperation: "source-over",
    fillStyle: "#ffffff" as string | MockGradient,
    strokeStyle: "#000000" as string | MockGradient,
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    font: "600 24px sans-serif",
    textAlign: "center",
    textBaseline: "middle",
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
    measureText: (text: string) => ({ width: Math.max(24, text.length * 10) }),
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number): MockGradient => {
      const stops: Array<{ offset: number; color: string }> = [];
      return {
        __isMockGradient: true,
        x0,
        y0,
        x1,
        y1,
        stops,
        addColorStop: (offset: number, color: string) => {
          stops.push({ offset, color });
        },
      };
    },
    createRadialGradient: () => ({ addColorStop: () => {} }),
    clearRect: () => {
      buffer.data.fill(0);
    },
    fillRect: () => {
      const style = ctx.fillStyle;
      if (typeof style === "string" && style.startsWith("#")) {
        paintRect(0, 0, width - 1, height - 1, style);
      }
    },
    strokeText: (text: string, x: number, y: number) => {
      strokeCalls.push({
        text,
        color: typeof ctx.strokeStyle === "string" ? ctx.strokeStyle : "gradient",
        lineWidth: ctx.lineWidth,
        shadowColor: ctx.shadowColor,
      });
      const halfW = Math.max(12, Math.min(width * 0.35, text.length * 4));
      const halfH = Math.max(6, Math.min(height * 0.14, 10));
      const pad = Math.max(1, ctx.lineWidth * 0.5);
      if (ctx.shadowColor && ctx.shadowColor !== "transparent") {
        paintRect(
          x - halfW - pad + ctx.shadowOffsetX,
          y - halfH - pad + ctx.shadowOffsetY,
          x + halfW + pad + ctx.shadowOffsetX,
          y + halfH + pad + ctx.shadowOffsetY,
          "#331111",
        );
      }
      paintRect(
        x - halfW - pad,
        y - halfH - pad,
        x + halfW + pad,
        y + halfH + pad,
        ctx.strokeStyle,
      );
    },
    fillText: (text: string, x: number, y: number) => {
      fillCalls.push({
        text,
        isGradient: typeof ctx.fillStyle !== "string",
      });
      const halfW = Math.max(12, Math.min(width * 0.35, text.length * 4));
      const halfH = Math.max(6, Math.min(height * 0.14, 10));
      paintRect(x - halfW, y - halfH, x + halfW, y + halfH, ctx.fillStyle);
    },
    drawImage: (src: unknown) => {
      const srcBuf = (src as { __buffer?: PixelBufferLike })?.__buffer;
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

  return { canvas, buffer, strokeCalls, fillCalls };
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

describe("Issue #335: YouTubeサムネイル向けワープ文字・多重袋文字縁取り・文字グラデーション塗り", () => {
  beforeEach(() => {
    installMockLocalStorage();
    textWarpTelopActions.resetStore({ clearStorage: true });
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  afterEach(() => {
    textWarpTelopActions.resetStore({ clearStorage: true });
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  it("シナリオ 1: 6種すべてのワープ形状（アーチ・上弧・下弧・波型・旗型・ふくらみ）が互いに異なる変位場を持ち、bend=0 と none で厳密な恒等変換になる", () => {
    const samplePoints: ReadonlyArray<readonly [number, number]> = [
      [-0.8, -0.8],
      [-0.4, 0.0],
      [0.0, -1.0],
      [0.0, 0.0],
      [0.0, 1.0],
      [0.5, -0.5],
      [0.8, 0.8],
    ];

    // none および bend=0（歪み0）は全サンプル点で厳密に (0, 0)
    const activeKinds: readonly Exclude<TextWarpKind, "none">[] = [
      "arch",
      "arc_upper",
      "arc_lower",
      "wave",
      "flag",
      "bulge",
    ];
    expect(TEXT_WARP_KINDS).toHaveLength(7);

    for (const kind of ["none", ...activeKinds] as const) {
      const zeroWarp: TextWarpStyle = {
        kind,
        bendPercent: 0,
        horizontalDistort: 0,
        verticalDistort: 0,
      };
      expect(hasActiveTextWarp(zeroWarp)).toBe(false);
      for (const [u, v] of samplePoints) {
        expect(computeTextWarpOffset(u, v, zeroWarp)).toEqual({ dx: 0, dy: 0 });
      }
    }

    // 6種のアクティブワープ形状がすべて非ゼロかつ互いに固有の変位シグネチャを生成する
    const signatures = new Map<string, string>();
    for (const kind of activeKinds) {
      const style: TextWarpStyle = {
        kind,
        bendPercent: 45,
        horizontalDistort: 0,
        verticalDistort: 0,
      };
      expect(hasActiveTextWarp(style)).toBe(true);
      const vector = samplePoints.map(([u, v]) => {
        const off = computeTextWarpOffset(u, v, style);
        return `${off.dx.toFixed(4)},${off.dy.toFixed(4)}`;
      });
      const sig = vector.join("|");
      expect(sig).not.toBe(samplePoints.map(() => "0.0000,0.0000").join("|"));
      signatures.set(kind, sig);
    }
    expect(new Set(signatures.values()).size).toBe(6);

    // 幾何学的性質の確認：上弧は下辺(v=+1)固定、下弧は上辺(v=-1)固定、アーチは中央が上へ持ち上がる
    expect(
      computeTextWarpOffset(0, 1, {
        kind: "arc_upper",
        bendPercent: 50,
        horizontalDistort: 0,
        verticalDistort: 0,
      }).dy,
    ).toBe(0);
    expect(
      computeTextWarpOffset(0, -1, {
        kind: "arc_upper",
        bendPercent: 50,
        horizontalDistort: 0,
        verticalDistort: 0,
      }).dy,
    ).toBeLessThan(0);
    expect(
      computeTextWarpOffset(0, -1, {
        kind: "arc_lower",
        bendPercent: 50,
        horizontalDistort: 0,
        verticalDistort: 0,
      }).dy,
    ).toBe(0);
    expect(
      computeTextWarpOffset(0, 1, {
        kind: "arc_lower",
        bendPercent: 50,
        horizontalDistort: 0,
        verticalDistort: 0,
      }).dy,
    ).toBeGreaterThan(0);

    const archCenter = computeTextWarpOffset(0, 0, {
      kind: "arch",
      bendPercent: 60,
      horizontalDistort: 0,
      verticalDistort: 0,
    });
    const archEdge = computeTextWarpOffset(1, 0, {
      kind: "arch",
      bendPercent: 60,
      horizontalDistort: 0,
      verticalDistort: 0,
    });
    expect(archCenter.dy).toBeLessThan(0);
    expect(archEdge.dy).toBeGreaterThan(0);

    // 水平・垂直歪みの反映確認
    const withDistort = computeTextWarpOffset(0.6, 0.5, {
      kind: "arch",
      bendPercent: 20,
      horizontalDistort: 35,
      verticalDistort: -25,
    });
    const withoutDistort = computeTextWarpOffset(0.6, 0.5, {
      kind: "arch",
      bendPercent: 20,
      horizontalDistort: 0,
      verticalDistort: 0,
    });
    expect(withDistort.dx).not.toBe(withoutDistort.dx);
    expect(withDistort.dy).not.toBe(withoutDistort.dy);
  });

  it("シナリオ 2: 二重・三重の同心袋文字縁取り・文字グラデーション塗り・ワープ変形と6種定番サムネプリセットが通常テキストと明確に異なるピクセルハッシュを生成し、リセットで完全復元される", () => {
    const textSpec: TextLayerSpecDto_Serialize = {
      text: "衝撃の新機能！",
      fontFamily: "Noto Sans JP",
      fontSize: 72,
      colorHex: "#ffffff",
      align: "center",
      lineHeight: 1.2,
      outlineColorHex: null,
      outlineWidth: null,
    };

    const renderPlain = () => {
      const handle = createTextRasterMockCanvas(160, 96);
      const ctx = handle.canvas.getContext("2d");
      expect(ctx).not.toBeNull();
      if (!ctx) return handle;
      ctx.fillStyle = textSpec.colorHex;
      ctx.fillText(textSpec.text, 80, 48);
      return handle;
    };

    const plainHandle = renderPlain();
    const plainHash = hashRgba(plainHandle.buffer.data);

    // 無効設定では renderWarpedTelopTextToCanvas が false を返し描画へ介入しない
    const inactiveHandle = createTextRasterMockCanvas(160, 96);
    const inactiveCtx = inactiveHandle.canvas.getContext("2d");
    expect(inactiveCtx).not.toBeNull();
    if (!inactiveCtx) return;
    const inactiveApplied = renderWarpedTelopTextToCanvas(
      inactiveCtx,
      textSpec,
      createDefaultTextWarpTelopConfig(),
      { width: 160, height: 96, docWidth: 640 },
      { createOffscreenCanvas: (w, h) => createTextRasterMockCanvas(w, h).canvas },
    );
    expect(inactiveApplied).toBe(false);

    // 6種すべてのサムネプリセットが通常テキストとも互いにとも異なる画素ハッシュを生成する
    expect(TELOP_STYLE_PRESETS).toHaveLength(6);
    const presetHashes = new Map<string, string>();
    for (const preset of TELOP_STYLE_PRESETS) {
      const cfg = applyTelopStylePreset(preset.id);
      expect(hasActiveTextWarpTelop(cfg)).toBe(true);

      const handle = createTextRasterMockCanvas(160, 96);
      const ctx = handle.canvas.getContext("2d");
      expect(ctx).not.toBeNull();
      if (!ctx) return;

      const applied = renderWarpedTelopTextToCanvas(
        ctx,
        textSpec,
        cfg,
        { width: 160, height: 96, docWidth: 640 },
        { createOffscreenCanvas: (w, h) => createTextRasterMockCanvas(w, h).canvas },
      );
      expect(applied).toBe(true);
      const hash = hashRgba(handle.buffer.data);
      expect(hash).not.toBe(plainHash);
      presetHashes.set(preset.id, hash);
    }
    expect(new Set(presetHashes.values()).size).toBe(6);

    // 三重縁取り（バラエティ赤白三重）は外側から内側へ3回の同心縁取りが幅降順で描かれる
    const tripleNoWarp = {
      ...applyTelopStylePreset("variety_red_white"),
      warp: { kind: "none" as const, bendPercent: 0, horizontalDistort: 0, verticalDistort: 0 },
    };
    const tripleHandle = createTextRasterMockCanvas(160, 96);
    const tripleCtx = tripleHandle.canvas.getContext("2d");
    expect(tripleCtx).not.toBeNull();
    if (!tripleCtx) return;
    renderWarpedTelopTextToCanvas(
      tripleCtx,
      textSpec,
      tripleNoWarp,
      { width: 160, height: 96, docWidth: 640 },
      { createOffscreenCanvas: (w, h) => createTextRasterMockCanvas(w, h).canvas },
    );
    expect(tripleHandle.strokeCalls).toHaveLength(3);
    expect(tripleHandle.strokeCalls[0].lineWidth).toBeGreaterThan(
      tripleHandle.strokeCalls[1].lineWidth,
    );
    expect(tripleHandle.strokeCalls[1].lineWidth).toBeGreaterThan(
      tripleHandle.strokeCalls[2].lineWidth,
    );
    expect(tripleHandle.fillCalls[0]?.isGradient).toBe(true);

    // warpTextCanvas2D & warpRgbaBufferWithTextWarp が実際にピクセル位置を変形する
    const unwarpedHash = hashRgba(tripleHandle.buffer.data);
    const warpedCanvas = warpTextCanvas2D(
      tripleHandle.canvas,
      { kind: "wave", bendPercent: 40, horizontalDistort: 0, verticalDistort: 0 },
      { createOffscreenCanvas: (w, h) => createTextRasterMockCanvas(w, h).canvas },
    );
    const warpedBuf = (warpedCanvas as unknown as { __buffer: PixelBufferLike }).__buffer;
    expect(hashRgba(warpedBuf.data)).not.toBe(unwarpedHash);

    const identityBuf = warpRgbaBufferWithTextWarp(tripleHandle.buffer.data, 160, 96, {
      kind: "wave",
      bendPercent: 0,
      horizontalDistort: 0,
      verticalDistort: 0,
    });
    expect(buffersEqual(identityBuf, tripleHandle.buffer.data)).toBe(true);

    // 不正データでもクラッシュせず安全な初期値へ正規化される
    expect(normalizeTextWarpTelopConfig(null)).toEqual(createDefaultTextWarpTelopConfig());
  });

  it("シナリオ 3: 専用ストアの参照安定性・永続化・photoProRenderer ライブ描画（Before/After バイパス＆リセット復元）・PhotoInspector 初期折りたたみ <details> と純日本語UIを検証する", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "WarpTelop_Studio_335",
      canvas: { width: 640, height: 360, fps: 30, backgroundHex: "#141518" },
    });
    const projectWithText = await client.addLayer({
      projectId: baseProject.id,
      name: "サムネ見出し",
      kind: "text",
      textSpec: {
        text: "衝撃ゴールド見出し",
        fontFamily: "Noto Sans JP",
        fontSize: 72,
        colorHex: "#ffffff",
        align: "center",
        lineHeight: 1.2,
        outlineColorHex: null,
        outlineWidth: null,
      },
    });
    const textLayer = projectWithText.layers.find((layer) => layer.kind === "text");
    expect(textLayer).toBeDefined();
    if (!textLayer) return;

    // 1. useSyncExternalStore 参照安定性
    const snapA = getTextWarpTelopState();
    const snapB = getTextWarpTelopState();
    expect(snapA).toBe(snapB);

    // 2. プロジェクト・レイヤー別適用と localStorage 永続化・復元
    const appliedPreset = textWarpTelopActions.applyPreset(
      textLayer.id,
      "youtube_shock_gold",
      projectWithText.id,
    );
    expect(appliedPreset.enabled).toBe(true);
    expect(appliedPreset.presetId).toBe("youtube_shock_gold");
    expect(
      hasActiveTextWarpTelopForLayer(getTextWarpTelopState(), textLayer.id, projectWithText.id),
    ).toBe(true);
    expect(storage.getItem(PHOTO_TEXT_WARP_TELOP_STORAGE_KEY)).not.toBeNull();

    textWarpTelopActions.resetStore({ clearStorage: false });
    expect(
      hasActiveTextWarpTelopForLayer(getTextWarpTelopState(), textLayer.id, projectWithText.id),
    ).toBe(false);
    textWarpTelopActions.hydrateFromStorage();
    expect(
      resolveLayerTextWarpTelop(getTextWarpTelopState(), textLayer.id, projectWithText.id),
    ).toEqual(appliedPreset);

    // 3. photoProRenderer のライブ描画：適用中 vs Before/After バイパス vs リセット後完全一致
    const liveCanvas = createTextRasterMockCanvas(160, 96);
    const hist = renderPhotoProToCanvas(liveCanvas.canvas, projectWithText, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      activeLayerId: textLayer.id,
      createOffscreenCanvas: (w, h) => createTextRasterMockCanvas(w, h).canvas,
    });
    expect(hist).not.toBeNull();

    const beforeCanvas = createTextRasterMockCanvas(160, 96);
    renderPhotoProToCanvas(beforeCanvas.canvas, projectWithText, new Map(), {
      bypassAdjustment: true,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      activeLayerId: textLayer.id,
      createOffscreenCanvas: (w, h) => createTextRasterMockCanvas(w, h).canvas,
    });
    expect(hashRgba(liveCanvas.buffer.data)).not.toBe(hashRgba(beforeCanvas.buffer.data));

    // リセットすると元の通常テキスト描画と 1 バイトの差もなく復元される
    textWarpTelopActions.resetLayerConfig(textLayer.id, projectWithText.id);
    const restoredCanvas = createTextRasterMockCanvas(160, 96);
    renderPhotoProToCanvas(restoredCanvas.canvas, projectWithText, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      activeLayerId: textLayer.id,
      createOffscreenCanvas: (w, h) => createTextRasterMockCanvas(w, h).canvas,
    });
    expect(buffersEqual(restoredCanvas.buffer.data, beforeCanvas.buffer.data)).toBe(true);

    // 4. PhotoInspector の初期折りたたみ <details> 不変条件とカテゴリ維持
    const effectsCat = PHOTO_INSPECTOR_CATEGORIES.find((cat) => cat.id === "effects");
    expect(effectsCat?.sections).toEqual([
      "layerStyles",
      "magicWand",
      "liquify",
      "filters",
      "transform",
    ]);

    const studio = buildMockStudioController(projectWithText, {
      selectedLayerId: textLayer.id,
      density: "laptop",
    });
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio,
        initialOpenSection: "layerStyles",
      }),
    );

    const gradIdx = inspectorHtml.indexOf('data-testid="photo-inspector-gradient-pattern-section"');
    const warpIdx = inspectorHtml.indexOf('data-testid="photo-inspector-text-warp-telop-section"');
    expect(gradIdx).toBeGreaterThan(-1);
    expect(warpIdx).toBeGreaterThan(gradIdx);
    expect(inspectorHtml).toContain("ワープ文字・多重縁取り装飾");

    const detailsTagMatch = inspectorHtml.match(
      /<details[^>]*data-testid="photo-inspector-text-warp-telop-section"[^>]*>/,
    );
    expect(detailsTagMatch).not.toBeNull();
    expect(detailsTagMatch?.[0]).not.toContain(" open");

    // 5. パネル本体の純日本語UI（6プリセット・7ワープ種別・3重縁取り・文字グラデーション・単一リセット）
    const panelHtml = renderToStaticMarkup(
      createElement(TextWarpTelopPanel, {
        config: appliedPreset,
        layerName: textLayer.name,
        isTextLayer: true,
        onChange: () => {},
      }),
    );
    for (const preset of TELOP_STYLE_PRESETS) {
      expect(panelHtml).toContain(`data-testid="telop-preset-${preset.id}"`);
      expect(panelHtml).toContain(preset.label);
    }
    for (const kind of TEXT_WARP_KINDS) {
      expect(panelHtml).toContain(`data-testid="telop-warp-kind-${kind.id}"`);
      expect(panelHtml).toContain(`>${kind.label}<`);
    }
    expect(panelHtml).toContain("曲がり強さ");
    expect(panelHtml).toContain("内側縁取り");
    expect(panelHtml).toContain("中間縁取り");
    expect(panelHtml).toContain("外側縁取り");
    expect(panelHtml).toContain("文字グラデーション塗り");
    expect(panelHtml).toContain("開始色");
    expect(panelHtml).toContain("中間色");
    expect(panelHtml).toContain("終了色");
    expect(panelHtml.match(/>リセット</g) ?? []).toHaveLength(1);
  });
});
