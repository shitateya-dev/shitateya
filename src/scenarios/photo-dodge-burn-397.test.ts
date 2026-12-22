import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { DodgeBurnPanel } from "../features/photo/DodgeBurnPanel";
import {
  applyDodgeBurnStrokesToImageData,
  computeTonalRangeWeight,
  type DodgeBurnStroke,
  dodgeBurnRadiusPxToNormalized,
  hasActiveDodgeBurn,
} from "../features/photo/dodgeBurnEngine";
import {
  dodgeBurnActions,
  getDodgeBurnState,
  PHOTO_DODGE_BURN_STORAGE_KEY,
  resolveLayerDodgeBurn,
  resolveProjectDodgeBurnMap,
} from "../features/photo/dodgeBurnStore";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import { photoProActions } from "../features/photo/photoProStore";
import { getRetouchHealState, retouchHealActions } from "../features/photo/retouchHealStore";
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
  rgba: readonly [number, number, number, number],
): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgba[0];
    data[i + 1] = rgba[1];
    data[i + 2] = rgba[2];
    data[i + 3] = rgba[3];
  }
  return { width, height, data };
}

function createSplitDarkBrightBuffer(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  const midX = Math.floor(width / 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const v = x < midX ? 40 : 220;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function getPixel(buf: PixelBufferLike, x: number, y: number): [number, number, number, number] {
  const idx = (y * buf.width + x) * 4;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2], buf.data[idx + 3]];
}

function pixelLuma(rgba: readonly [number, number, number, number]): number {
  return 0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2];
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

describe("Issue #397: 非破壊 覆い焼き・焼き込み・スポンジ局所レタッチブラシ", () => {
  beforeEach(() => {
    installMockLocalStorage();
    dodgeBurnActions.resetAllForTests();
    retouchHealActions.resetAllForTests();
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  afterEach(() => {
    dodgeBurnActions.resetAllForTests();
    retouchHealActions.resetAllForTests();
    photoProActions.resetPhotoProState({ clearStorage: true });
  });

  it("シナリオ 1: 中間グレー RGB(128,128,128) に覆い焼き（中間調）を塗ると中央輝度が 150 超まで上昇し、未描画の隅と無効時はビット同一に保たれる", () => {
    const width = 96;
    const height = 96;
    const buf = createSolidBuffer(width, height, [128, 128, 128, 255]);
    const original = new Uint8ClampedArray(buf.data);

    // 空ストローク・enabled=false ではゼロオーバーヘッド no-op（完全ビット同一）
    expect(applyDodgeBurnStrokesToImageData(buf, [])).toBe(false);
    expect(maxAbsBufferDiff(buf.data, original)).toBe(0);

    const dodgeStroke: DodgeBurnStroke = {
      id: "dodge_mid_1",
      mode: "dodge",
      range: "midtones",
      exposurePct: 60,
      radiusNorm: dodgeBurnRadiusPxToNormalized(16, width, height),
      hardness: 50,
      protectTones: true,
      points: [{ x: 0.5, y: 0.5 }],
    };

    expect(applyDodgeBurnStrokesToImageData(buf, [dodgeStroke], { enabled: false })).toBe(false);
    expect(maxAbsBufferDiff(buf.data, original)).toBe(0);

    // 覆い焼き適用
    expect(applyDodgeBurnStrokesToImageData(buf, [dodgeStroke])).toBe(true);
    const center = getPixel(buf, 48, 48);
    expect(pixelLuma(center)).toBeGreaterThan(150);
    expect(center[3]).toBe(255);

    // ブラシ半径外の四隅は 1 ビットも改変されない
    for (const [cx, cy] of [
      [2, 2],
      [93, 2],
      [2, 93],
      [93, 93],
    ]) {
      expect(getPixel(buf, cx, cy)).toEqual([128, 128, 128, 255]);
    }
  });

  it("シナリオ 2: 中間グレー RGB(128,128,128) に焼き込み（中間調）を塗ると中央輝度が 105 未満へ引き締まり、未描画の隅はビット同一を保つ", () => {
    const width = 96;
    const height = 96;
    const buf = createSolidBuffer(width, height, [128, 128, 128, 255]);

    const burnStroke: DodgeBurnStroke = {
      id: "burn_mid_1",
      mode: "burn",
      range: "midtones",
      exposurePct: 60,
      radiusNorm: dodgeBurnRadiusPxToNormalized(16, width, height),
      hardness: 50,
      protectTones: true,
      points: [{ x: 0.5, y: 0.5 }],
    };

    expect(applyDodgeBurnStrokesToImageData(buf, [burnStroke])).toBe(true);
    const center = getPixel(buf, 48, 48);
    expect(pixelLuma(center)).toBeLessThan(105);
    expect(center[3]).toBe(255);

    // 四隅は完全未変更
    expect(getPixel(buf, 4, 4)).toEqual([128, 128, 128, 255]);
    expect(getPixel(buf, 92, 92)).toEqual([128, 128, 128, 255]);
  });

  it("シナリオ 3: 対象階調ターゲティングでシャドウ覆い焼きは暗部(40)を明部(220)より大きく持ち上げ、ハイライト覆い焼きは明部を暗部より大きく持ち上げる", () => {
    // 滑らかな重み付けカーブの基本特性を検証
    expect(computeTonalRangeWeight(0.15, "shadows")).toBeGreaterThan(0.9);
    expect(computeTonalRangeWeight(0.86, "shadows")).toBeLessThan(0.1);
    expect(computeTonalRangeWeight(0.5, "midtones")).toBeGreaterThan(0.95);
    expect(computeTonalRangeWeight(0.86, "highlights")).toBeGreaterThan(0.9);
    expect(computeTonalRangeWeight(0.15, "highlights")).toBeLessThan(0.1);

    const width = 96;
    const height = 96;

    // 左半分=暗部 RGB(40,40,40)、右半分=明部 RGB(220,220,220)
    const shadowsBuf = createSplitDarkBrightBuffer(width, height);
    const highlightsBuf = createSplitDarkBrightBuffer(width, height);

    const shadowStroke: DodgeBurnStroke = {
      id: "dodge_shadows_check",
      mode: "dodge",
      range: "shadows",
      exposurePct: 70,
      radiusNorm: dodgeBurnRadiusPxToNormalized(14, width, height),
      hardness: 60,
      protectTones: true,
      points: [
        { x: 0.25, y: 0.5 },
        { x: 0.75, y: 0.5 },
      ],
    };
    applyDodgeBurnStrokesToImageData(shadowsBuf, [shadowStroke]);
    const darkLiftWithShadows = pixelLuma(getPixel(shadowsBuf, 24, 48)) - 40;
    const brightLiftWithShadows = pixelLuma(getPixel(shadowsBuf, 72, 48)) - 220;
    expect(darkLiftWithShadows).toBeGreaterThan(25);
    expect(darkLiftWithShadows).toBeGreaterThan(brightLiftWithShadows * 5 + 10);

    const highlightStroke: DodgeBurnStroke = {
      id: "dodge_highlights_check",
      mode: "dodge",
      range: "highlights",
      exposurePct: 70,
      radiusNorm: dodgeBurnRadiusPxToNormalized(14, width, height),
      hardness: 60,
      protectTones: true,
      points: [
        { x: 0.25, y: 0.5 },
        { x: 0.75, y: 0.5 },
      ],
    };
    applyDodgeBurnStrokesToImageData(highlightsBuf, [highlightStroke]);
    const darkLiftWithHighlights = pixelLuma(getPixel(highlightsBuf, 24, 48)) - 40;
    const brightLiftWithHighlights = pixelLuma(getPixel(highlightsBuf, 72, 48)) - 220;
    expect(brightLiftWithHighlights).toBeGreaterThan(8);
    expect(brightLiftWithHighlights).toBeGreaterThan(darkLiftWithHighlights * 5 + 5);
  });

  it("シナリオ 4: 有彩色パッチ RGB(180,100,100) にスポンジ彩度アップで R-G 差が拡大し、彩度ダウンで無彩色方向へ R-G 差が縮小する", () => {
    const width = 96;
    const height = 96;
    const satBuf = createSolidBuffer(width, height, [180, 100, 100, 255]);
    const desatBuf = createSolidBuffer(width, height, [180, 100, 100, 255]);
    const baseSpread = 180 - 100;

    const satStroke: DodgeBurnStroke = {
      id: "sponge_sat_1",
      mode: "sponge_saturate",
      range: "midtones",
      exposurePct: 65,
      radiusNorm: dodgeBurnRadiusPxToNormalized(16, width, height),
      hardness: 50,
      protectTones: true,
      points: [{ x: 0.5, y: 0.5 }],
    };
    applyDodgeBurnStrokesToImageData(satBuf, [satStroke]);
    const satCenter = getPixel(satBuf, 48, 48);
    const satSpread = satCenter[0] - satCenter[1];
    expect(satSpread).toBeGreaterThan(baseSpread + 20);
    // ブラシ外の隅は未変更
    expect(getPixel(satBuf, 4, 4)).toEqual([180, 100, 100, 255]);

    const desatStroke: DodgeBurnStroke = {
      id: "sponge_desat_1",
      mode: "sponge_desaturate",
      range: "midtones",
      exposurePct: 65,
      radiusNorm: dodgeBurnRadiusPxToNormalized(16, width, height),
      hardness: 50,
      protectTones: true,
      points: [{ x: 0.5, y: 0.5 }],
    };
    applyDodgeBurnStrokesToImageData(desatBuf, [desatStroke]);
    const desatCenter = getPixel(desatBuf, 48, 48);
    const desatSpread = desatCenter[0] - desatCenter[1];
    expect(desatSpread).toBeLessThan(baseSpread - 20);
    expect(desatSpread).toBeGreaterThanOrEqual(0);
    expect(getPixel(desatBuf, 4, 4)).toEqual([180, 100, 100, 255]);
  });

  it("シナリオ 5: undoLastStroke・元画像と比較・enabled=false・clearStrokes でビット同一復元（maxAbsDiff===0）され、永続化・競合排他・日本語 UI・初期折りたたみ <details> が機能する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "DodgeBurn_Scenario_397",
      canvas: { width: 96, height: 96, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "スタジオポートレート.png",
      kind: "image",
      sourcePath: "/samples/studio_portrait.png",
    });
    const layerId = project.layers[0].id;
    const seedPhoto = createSolidBuffer(96, 96, [128, 128, 128, 255]);

    const renderWithCurrentStore = (bypassAdjustment = false) => {
      const target = createRasterMockCanvas(96, 96, seedPhoto);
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
    expect(getPixel(baselineBuf, 48, 48)).toEqual([128, 128, 128, 255]);

    // ストローク適用 → renderPhotoProToCanvas（ライブプレビュー＋書き出し共通経路）へ反映される
    dodgeBurnActions.setMode(layerId, "dodge", project.id);
    dodgeBurnActions.setRange(layerId, "midtones", project.id);
    dodgeBurnActions.setBrushParams(
      layerId,
      { exposurePct: 65, radiusPx: 20, hardness: 40, protectTones: true },
      project.id,
    );
    dodgeBurnActions.appendStroke(
      layerId,
      {
        id: "db_live_1",
        mode: "dodge",
        range: "midtones",
        exposurePct: 65,
        radiusNorm: 0.16,
        hardness: 40,
        protectTones: true,
        points: [{ x: 0.5, y: 0.5 }],
      },
      project.id,
    );

    const dodgedBuf = renderWithCurrentStore();
    expect(maxAbsBufferDiff(dodgedBuf.data, baselineBuf.data)).toBeGreaterThan(20);
    expect(pixelLuma(getPixel(dodgedBuf, 48, 48))).toBeGreaterThan(150);

    // bypassAdjustment=true（分割比較 Before 側）はビット同一
    expect(maxAbsBufferDiff(renderWithCurrentStore(true).data, baselineBuf.data)).toBe(0);

    // showBeforeOriginal=true（元画像と比較）→ ビット同一
    dodgeBurnActions.setShowBeforeOriginal(layerId, true, project.id);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, baselineBuf.data)).toBe(0);
    dodgeBurnActions.setShowBeforeOriginal(layerId, false, project.id);

    // enabled=false（一時無効）→ ビット同一
    dodgeBurnActions.toggleEnabled(layerId, project.id);
    expect(resolveLayerDodgeBurn(getDodgeBurnState(), layerId, project.id).enabled).toBe(false);
    expect(
      hasActiveDodgeBurn(resolveLayerDodgeBurn(getDodgeBurnState(), layerId, project.id)),
    ).toBe(false);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, baselineBuf.data)).toBe(0);

    // 再有効化 → 適用結果が完全復帰
    dodgeBurnActions.toggleEnabled(layerId, project.id);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, dodgedBuf.data)).toBe(0);

    // 参照安定性 + localStorage 永続化復元
    const snap1 = getDodgeBurnState();
    const snap2 = getDodgeBurnState();
    expect(snap1).toBe(snap2);
    const map1 = resolveProjectDodgeBurnMap(snap1, project.id);
    const map2 = resolveProjectDodgeBurnMap(snap2, project.id);
    expect(map1).toBe(map2);
    expect(globalThis.localStorage.getItem(PHOTO_DODGE_BURN_STORAGE_KEY)).toContain(
      `${project.id}::${layerId}`,
    );
    dodgeBurnActions.reloadFromStorage();
    const restored = resolveLayerDodgeBurn(getDodgeBurnState(), layerId, project.id);
    expect(restored.strokes).toHaveLength(1);
    expect(restored.exposurePct).toBe(65);
    expect(restored.radiusPx).toBe(20);

    // undoLastStroke → ビット同一（maxAbsDiff === 0）
    dodgeBurnActions.undoLastStroke(layerId, project.id);
    expect(resolveLayerDodgeBurn(getDodgeBurnState(), layerId, project.id).strokes).toHaveLength(0);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, baselineBuf.data)).toBe(0);

    // 2件追加して clearStrokes → ビット同一（maxAbsDiff === 0）
    dodgeBurnActions.appendStroke(
      layerId,
      {
        id: "db_live_2",
        mode: "burn",
        range: "shadows",
        exposurePct: 50,
        radiusNorm: 0.12,
        hardness: 35,
        protectTones: true,
        points: [{ x: 0.4, y: 0.4 }],
      },
      project.id,
    );
    dodgeBurnActions.clearStrokes(layerId, project.id);
    expect(maxAbsBufferDiff(renderWithCurrentStore().data, baselineBuf.data)).toBe(0);

    // RetouchHealPanel の描画モードとの競合自動排他
    retouchHealActions.setPaintActive(true);
    expect(getRetouchHealState().paintActive).toBe(true);
    dodgeBurnActions.setPaintActive(true);
    expect(getDodgeBurnState().paintActive).toBe(true);
    expect(getRetouchHealState().paintActive).toBe(false);

    // PhotoInspector カテゴリ不変条件＆初期折りたたみ <details open={false}> 検証
    expect(PHOTO_INSPECTOR_CATEGORIES).toHaveLength(4);
    const studio = buildMockStudioController(project, {
      selectedLayerId: layerId,
      density: "laptop",
    });
    const inspectorHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio }));
    const detailsTag = inspectorHtml.match(
      /<details[^>]*data-testid="photo-inspector-dodge-burn-section"[^>]*>/,
    );
    expect(detailsTag).not.toBeNull();
    expect(detailsTag?.[0]).not.toContain(" open");
    expect(inspectorHtml).toContain("覆い焼き・焼き込み・スポンジ");

    // DodgeBurnPanel 純日本語ラベル検証
    const panelHtml = renderToStaticMarkup(
      createElement(DodgeBurnPanel, {
        state: resolveLayerDodgeBurn(getDodgeBurnState(), layerId, project.id),
        layerName: project.layers[0].name,
        paintActive: true,
        onSetMode: () => {},
        onSetRange: () => {},
        onUpdateBrushParams: () => {},
        onTogglePaintActive: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onUndoLastStroke: () => {},
        onClearStrokes: () => {},
      }),
    );
    for (const label of [
      "覆い焼き (明るく)",
      "焼き込み (暗く)",
      "彩度アップ",
      "彩度ダウン",
      "対象階調",
      "シャドウ",
      "中間調",
      "ハイライト",
      "強さ",
      "サイズ",
      "硬さ",
      "色味を保護",
      "キャンバス上で描画",
      "1つ戻す",
      "元画像と比較",
      "すべて戻す",
    ]) {
      expect(panelHtml).toContain(label);
    }

    // PhotoViewport ライブ HUD が描画される
    const viewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(viewportHtml).toContain('data-testid="dodge-burn-active-hud"');
  });
});
