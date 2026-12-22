import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { ColorSwatchesPanel } from "../features/photo/ColorSwatchesPanel";
import { colorSwatchesActions } from "../features/photo/colorSwatchesStore";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import { photoProActions } from "../features/photo/photoProStore";
import { SemanticPaintPanel } from "../features/photo/SemanticPaintPanel";
import {
  applySemanticPaintToImageData,
  computeGapClosingFloodFill,
  detectUnpaintedRegions,
} from "../features/photo/semanticPaintEngine";
import {
  getSemanticPaintState,
  PHOTO_SEMANTIC_PAINT_STORAGE_KEY,
  resolveProjectSemanticPaint,
  semanticPaintActions,
} from "../features/photo/semanticPaintStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

interface MockCanvasHarness {
  readonly canvas: HTMLCanvasElement;
  readonly buffer: PixelBufferLike;
}

function createPixelCanvasHarness(
  width: number,
  height: number,
  initialRgba?: Uint8ClampedArray,
): MockCanvasHarness {
  const data = initialRgba
    ? new Uint8ClampedArray(initialRgba)
    : new Uint8ClampedArray(width * height * 4);
  if (!initialRgba) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = 255;
    }
  }
  const buffer: PixelBufferLike = { width, height, data };

  const parseFillHex = (style: string): [number, number, number, number] => {
    const trimmed = (style || "").trim();
    const hexMatch = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
    if (hexMatch) {
      const hex = hexMatch[1];
      return [
        Number.parseInt(hex.slice(0, 2), 16),
        Number.parseInt(hex.slice(2, 4), 16),
        Number.parseInt(hex.slice(4, 6), 16),
        255,
      ];
    }
    return [255, 255, 255, 255];
  };

  let fillStyle = "#ffffff";
  const ctx = {
    canvas: null as unknown as HTMLCanvasElement,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(val: string) {
      fillStyle = val;
    },
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    filter: "none",
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    rect() {},
    ellipse() {},
    fill() {},
    stroke() {},
    clip() {},
    drawImage(src: unknown) {
      const srcHarness = (src as { __buffer?: PixelBufferLike } | null)?.__buffer;
      if (!srcHarness) return;
      if (srcHarness.width === width && srcHarness.height === height) {
        for (let i = 0; i < data.length; i += 4) {
          const sa = srcHarness.data[i + 3] / 255;
          if (sa <= 0) continue;
          if (sa >= 0.999) {
            data[i] = srcHarness.data[i];
            data[i + 1] = srcHarness.data[i + 1];
            data[i + 2] = srcHarness.data[i + 2];
            data[i + 3] = 255;
          } else {
            const inv = 1 - sa;
            data[i] = Math.round(srcHarness.data[i] * sa + data[i] * inv);
            data[i + 1] = Math.round(srcHarness.data[i + 1] * sa + data[i + 1] * inv);
            data[i + 2] = Math.round(srcHarness.data[i + 2] * sa + data[i + 2] * inv);
            data[i + 3] = 255;
          }
        }
      }
    },
    clearRect() {
      // keep initial line-art backing when simulating pre-drawn layer canvas
    },
    fillRect(x: number, y: number, w: number, h: number) {
      // Only fill when explicit solid layer draw occurs; preserve preloaded line-art when initialRgba is set
      if (initialRgba) return;
      const [r, g, b, a] = parseFillHex(fillStyle);
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const off = (py * width + px) * 4;
          data[off] = r;
          data[off + 1] = g;
          data[off + 2] = b;
          data[off + 3] = a;
        }
      }
    },
    getImageData(_x: number, _y: number, _w: number, _h: number) {
      return {
        width,
        height,
        data: new Uint8ClampedArray(data),
      };
    },
    putImageData(img: PixelBufferLike) {
      data.set(img.data);
    },
  };

  const canvas = {
    width,
    height,
    __buffer: buffer,
    getContext() {
      return ctx;
    },
  } as unknown as HTMLCanvasElement;
  ctx.canvas = canvas;
  return { canvas, buffer };
}

function createWhiteLineArtCanvas(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 255;
    rgba[i + 1] = 255;
    rgba[i + 2] = 255;
    rgba[i + 3] = 255;
  }
  return rgba;
}

function drawBlackBoxWithOptionalGap(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  box: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly topGapStartOffset?: number;
    readonly topGapWidth?: number;
  },
): void {
  const setDark = (px: number, py: number) => {
    if (px < 0 || py < 0 || px >= width || py >= height) return;
    const off = (py * width + px) * 4;
    rgba[off] = 16;
    rgba[off + 1] = 16;
    rgba[off + 2] = 16;
    rgba[off + 3] = 255;
  };
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.w - 1;
  const y1 = box.y + box.h - 1;
  const gapStart = box.topGapStartOffset !== undefined ? x0 + box.topGapStartOffset : -1;
  const gapEnd = gapStart >= 0 && box.topGapWidth ? gapStart + box.topGapWidth - 1 : -1;

  for (let x = x0; x <= x1; x += 1) {
    if (gapStart < 0 || x < gapStart || x > gapEnd) {
      setDark(x, y0);
    }
    setDark(x, y1);
  }
  for (let y = y0; y <= y1; y += 1) {
    setDark(x0, y);
    setDark(x1, y);
  }
}

function readRgbAt(
  rgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): [number, number, number] {
  const off = (y * width + x) * 4;
  return [rgba[off], rgba[off + 1], rgba[off + 2]];
}

function createMemoryStorage(): Storage {
  const backing = new Map<string, string>();
  return {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, value);
    },
  };
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    workspace: "photo",
    density: "desktop",
    viewportWidth: 1920,
    project,
    timeline: null,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: noop,
    activeTool: "select",
    setActiveTool: noop,
    loadedImages: new Map(),
    histogram: null,
    setHistogram: noop,
    addLayerOfKind: asyncNoop,
    updateLayer: asyncNoop,
    applyMasterAdjustment: asyncNoop,
    ...overrides,
  } as unknown as StudioStateController;
}

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  semanticPaintActions.resetStore({ clearStorage: true });
  colorSwatchesActions.resetStore({ clearStorage: true });
  photoProActions.resetPhotoProState();
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
});

describe("Issue #495: 部位別セマンティック色見本パレット・隙間閉じ塗り・塗り残し検査シナリオ", () => {
  it("シナリオ 1: 同じ RGB 色 (#3B82F6) を持つ『主人公・服』『別キャラ・服』『背景・壁』を複数絵で塗り分け、『主人公・服』のみを一括変更しても他は 1px も変わらない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "アニメ仕上げカット集",
      canvas: { width: 120, height: 80, fps: 30, backgroundHex: "#FFFFFF" },
    });
    const afterLayerA = await client.addLayer({
      projectId: project.id,
      name: "カット1（立ち絵）",
      kind: "solid_fill",
      fillHex: "#FFFFFF",
    });
    const afterLayerB = await client.addLayer({
      projectId: project.id,
      name: "カット2（アップ）",
      kind: "solid_fill",
      fillHex: "#FFFFFF",
    });
    const layerA = afterLayerA.layers[afterLayerA.layers.length - 1];
    const layerB = afterLayerB.layers[afterLayerB.layers.length - 1];

    // 3 つとも同じ RGB (#3B82F6) だが異なる colorId で登録されていることを確認
    const initialState = resolveProjectSemanticPaint(getSemanticPaintState(), project.id);
    const heroSwatch = initialState.palette.swatches.find((s) => s.colorId === "sem_hero_clothes");
    const otherSwatch = initialState.palette.swatches.find(
      (s) => s.colorId === "sem_other_clothes",
    );
    const bgSwatch = initialState.palette.swatches.find((s) => s.colorId === "sem_bg_wall");
    expect(heroSwatch?.hex).toBe("#3B82F6");
    expect(otherSwatch?.hex).toBe("#3B82F6");
    expect(bgSwatch?.hex).toBe("#3B82F6");

    // カット1・カット2 それぞれの線画に 3 つの閉領域（主人公服・別キャラ服・背景壁）を配置
    const lineArtA = createWhiteLineArtCanvas(120, 80);
    drawBlackBoxWithOptionalGap(lineArtA, 120, 80, { x: 8, y: 10, w: 28, h: 30 }); // 主人公・服
    drawBlackBoxWithOptionalGap(lineArtA, 120, 80, { x: 46, y: 10, w: 28, h: 30 }); // 別キャラ・服
    drawBlackBoxWithOptionalGap(lineArtA, 120, 80, { x: 84, y: 10, w: 28, h: 30 }); // 背景・壁

    const lineArtB = createWhiteLineArtCanvas(120, 80);
    drawBlackBoxWithOptionalGap(lineArtB, 120, 80, { x: 12, y: 36, w: 26, h: 30 }); // 主人公・服
    drawBlackBoxWithOptionalGap(lineArtB, 120, 80, { x: 48, y: 36, w: 26, h: 30 }); // 別キャラ・服
    drawBlackBoxWithOptionalGap(lineArtB, 120, 80, { x: 84, y: 36, w: 26, h: 30 }); // 背景・壁

    // 両レイヤーへ colorId 紐づけ塗り
    expect(
      semanticPaintActions.applyGapClosingFloodFill(
        {
          layerId: layerA.id,
          sourceRgba: lineArtA,
          width: 120,
          height: 80,
          seedX: 20,
          seedY: 22,
          colorId: "sem_hero_clothes",
        },
        project.id,
      ),
    ).not.toBeNull();
    expect(
      semanticPaintActions.applyGapClosingFloodFill(
        {
          layerId: layerA.id,
          sourceRgba: lineArtA,
          width: 120,
          height: 80,
          seedX: 58,
          seedY: 22,
          colorId: "sem_other_clothes",
        },
        project.id,
      ),
    ).not.toBeNull();
    expect(
      semanticPaintActions.applyGapClosingFloodFill(
        {
          layerId: layerA.id,
          sourceRgba: lineArtA,
          width: 120,
          height: 80,
          seedX: 96,
          seedY: 22,
          colorId: "sem_bg_wall",
        },
        project.id,
      ),
    ).not.toBeNull();

    expect(
      semanticPaintActions.applyGapClosingFloodFill(
        {
          layerId: layerB.id,
          sourceRgba: lineArtB,
          width: 120,
          height: 80,
          seedX: 24,
          seedY: 50,
          colorId: "sem_hero_clothes",
        },
        project.id,
      ),
    ).not.toBeNull();
    expect(
      semanticPaintActions.applyGapClosingFloodFill(
        {
          layerId: layerB.id,
          sourceRgba: lineArtB,
          width: 120,
          height: 80,
          seedX: 60,
          seedY: 50,
          colorId: "sem_other_clothes",
        },
        project.id,
      ),
    ).not.toBeNull();
    expect(
      semanticPaintActions.applyGapClosingFloodFill(
        {
          layerId: layerB.id,
          sourceRgba: lineArtB,
          width: 120,
          height: 80,
          seedX: 96,
          seedY: 50,
          colorId: "sem_bg_wall",
        },
        project.id,
      ),
    ).not.toBeNull();

    // 変更前：両カットの 3 領域とも同一 RGB (59, 130, 246)
    const projectOnlyA: ProjectSnapshotDto_Serialize = { ...afterLayerB, layers: [layerA] };
    const projectOnlyB: ProjectSnapshotDto_Serialize = { ...afterLayerB, layers: [layerB] };

    const renderCut = (proj: ProjectSnapshotDto_Serialize, baseLineArt: Uint8ClampedArray) => {
      const harness = createPixelCanvasHarness(120, 80, baseLineArt);
      renderPhotoProToCanvas(harness.canvas, proj, new Map(), {
        bypassAdjustment: false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
      });
      return harness.buffer.data;
    };

    const beforeA = renderCut(projectOnlyA, lineArtA);
    const beforeB = renderCut(projectOnlyB, lineArtB);
    expect(readRgbAt(beforeA, 120, 20, 22)).toEqual([59, 130, 246]);
    expect(readRgbAt(beforeA, 120, 58, 22)).toEqual([59, 130, 246]);
    expect(readRgbAt(beforeA, 120, 96, 22)).toEqual([59, 130, 246]);
    expect(readRgbAt(beforeB, 120, 24, 50)).toEqual([59, 130, 246]);
    expect(readRgbAt(beforeB, 120, 60, 50)).toEqual([59, 130, 246]);
    expect(readRgbAt(beforeB, 120, 96, 50)).toEqual([59, 130, 246]);

    // パレットの『主人公・服』だけを #E11D48 (225, 29, 72) へ一括変更！
    semanticPaintActions.updateSwatchColor("sem_hero_clothes", "#E11D48", project.id);

    const afterA = renderCut(projectOnlyA, lineArtA);
    const afterB = renderCut(projectOnlyB, lineArtB);

    // カット1・カット2 の『主人公・服』全内部ピクセルが一括更新されている
    for (let y = 12; y <= 37; y += 1) {
      for (let x = 10; x <= 33; x += 1) {
        expect(readRgbAt(afterA, 120, x, y)).toEqual([225, 29, 72]);
      }
    }
    for (let y = 38; y <= 63; y += 1) {
      for (let x = 14; x <= 35; x += 1) {
        expect(readRgbAt(afterB, 120, x, y)).toEqual([225, 29, 72]);
      }
    }

    // 同じ見た目 #3B82F6 だった『別キャラ・服』『背景・壁』は両カットとも 1 ピクセルも変化しない！
    for (let y = 12; y <= 37; y += 1) {
      for (let x = 48; x <= 71; x += 1) {
        expect(readRgbAt(afterA, 120, x, y)).toEqual([59, 130, 246]);
      }
      for (let x = 86; x <= 109; x += 1) {
        expect(readRgbAt(afterA, 120, x, y)).toEqual([59, 130, 246]);
      }
    }
    for (let y = 38; y <= 63; y += 1) {
      for (let x = 50; x <= 71; x += 1) {
        expect(readRgbAt(afterB, 120, x, y)).toEqual([59, 130, 246]);
      }
      for (let x = 86; x <= 107; x += 1) {
        expect(readRgbAt(afterB, 120, x, y)).toEqual([59, 130, 246]);
      }
    }
  });

  it("シナリオ 2: 3px の線画隙間を漏れゼロで塗り、未着色候補を順次確認して 1 件着色・1 件を『意図した透明』として除外・復元できる", () => {
    const projectId = "proj_gap_inspect";
    const layerId = "layer_lineart";
    const width = 120;
    const height = 80;
    const lineArt = createWhiteLineArtCanvas(width, height);

    // 領域1: 上辺中央に 3px の線画隙間がある閉領域
    drawBlackBoxWithOptionalGap(lineArt, width, height, {
      x: 10,
      y: 14,
      w: 32,
      h: 32,
      topGapStartOffset: 14,
      topGapWidth: 3,
    });
    // 領域2: 未着色ポケット A（あとで着色する対象）
    drawBlackBoxWithOptionalGap(lineArt, width, height, { x: 54, y: 14, w: 22, h: 24 });
    // 領域3: 未着色ポケット B（意図した透明として除外する対象）
    drawBlackBoxWithOptionalGap(lineArt, width, height, { x: 86, y: 14, w: 20, h: 24 });

    // 対照確認: 隙間閉じ 0px の通常塗りでは 3px の隙間から外側背景へ漏れる
    const leakyFill = computeGapClosingFloodFill(lineArt, width, height, 24, 30, {
      gapClosePx: 0,
      expandPx: 0,
    });
    expect(leakyFill.touchedCanvasBorder).toBe(true);
    expect(leakyFill.mask[2 * width + 2]).toBe(1);

    // 隙間閉じ 3px で領域1を塗る
    const region1 = semanticPaintActions.applyGapClosingFloodFill(
      {
        layerId,
        sourceRgba: lineArt,
        width,
        height,
        seedX: 24,
        seedY: 30,
        colorId: "sem_hero_clothes",
        gapClosePx: 3,
        expandPx: 1,
      },
      projectId,
    );
    expect(region1).not.toBeNull();
    expect(region1?.pixelCount).toBeGreaterThan(700);

    // 実画素合成して領域1内部の着色と隙間外側のゼロ漏れを検証
    const compositedAfterGapFill = new Uint8ClampedArray(lineArt);
    const stateAfterGap = resolveProjectSemanticPaint(getSemanticPaintState(), projectId);
    applySemanticPaintToImageData(
      { width, height, data: compositedAfterGapFill },
      stateAfterGap.palette,
      stateAfterGap.layers[layerId],
      { preserveLineArt: true },
    );

    // 領域1内部は #3B82F6 で着色
    expect(readRgbAt(compositedAfterGapFill, width, 24, 30)).toEqual([59, 130, 246]);
    expect(readRgbAt(compositedAfterGapFill, width, 12, 16)).toEqual([59, 130, 246]);
    // 3px 隙間のすぐ外側（y=13 および外周余白）は 1px も漏れておらず純白のまま！
    expect(readRgbAt(compositedAfterGapFill, width, 25, 13)).toEqual([255, 255, 255]);
    expect(readRgbAt(compositedAfterGapFill, width, 25, 5)).toEqual([255, 255, 255]);
    expect(readRgbAt(compositedAfterGapFill, width, 2, 2)).toEqual([255, 255, 255]);

    // 未着色（塗り残し）候補を自動検出 -> ポケットA・ポケットB の厳密に 2 件のみ検出される
    const candidates = semanticPaintActions.runUnpaintedInspection(
      { layerId, sourceRgba: lineArt, width, height, gapClosePx: 3 },
      projectId,
    );
    expect(candidates).toHaveLength(2);
    expect(candidates[0].centroidX).toBeGreaterThanOrEqual(54);
    expect(candidates[0].centroidX).toBeLessThanOrEqual(76);
    expect(candidates[1].centroidX).toBeGreaterThanOrEqual(86);
    expect(candidates[1].centroidX).toBeLessThanOrEqual(106);

    // 「次の塗り残しへ」で候補 2 へ進め、戻して候補 1 を選択中の肌色で即塗り
    const stepped = semanticPaintActions.stepUnpaintedCandidate(1);
    expect(stepped.activeIndex).toBe(1);
    semanticPaintActions.selectUnpaintedCandidate(0);

    const filledPocketA = semanticPaintActions.fillUnpaintedCandidate(
      {
        layerId,
        candidate: candidates[0],
        width,
        height,
        colorId: "sem_hero_skin",
      },
      projectId,
    );
    expect(filledPocketA).not.toBeNull();
    expect(getSemanticPaintState().inspection.candidates).toHaveLength(1);

    // 残る候補（ポケットB）を「意図した透明」として除外
    const remainingCandidate = getSemanticPaintState().inspection.candidates[0];
    const excluded = semanticPaintActions.excludeUnpaintedCandidate(
      {
        layerId,
        candidate: remainingCandidate,
        width,
        height,
        reason: "意図した透明",
      },
      projectId,
    );
    expect(excluded.reason).toBe("意図した透明");
    expect(getSemanticPaintState().inspection.candidates).toHaveLength(0);

    // 再検査しても除外済みポケットBは候補に上がらない
    const stateAfterInspect = resolveProjectSemanticPaint(getSemanticPaintState(), projectId);
    const rechecked = detectUnpaintedRegions(
      lineArt,
      width,
      height,
      stateAfterInspect.layers[layerId],
      { gapClosePx: 3 },
    );
    expect(rechecked).toHaveLength(0);

    // 合成画素でポケットAは肌色 #F6D5B8、除外したポケットBは未着色（白/透明のまま）
    const finalBuf = new Uint8ClampedArray(lineArt);
    applySemanticPaintToImageData(
      { width, height, data: finalBuf },
      stateAfterInspect.palette,
      stateAfterInspect.layers[layerId],
      { preserveLineArt: true },
    );
    expect(readRgbAt(finalBuf, width, 64, 24)).toEqual([246, 213, 184]);
    expect(readRgbAt(finalBuf, width, 96, 24)).toEqual([255, 255, 255]);

    // 除外解除で再び候補として復元できる
    semanticPaintActions.restoreExcludedRegion(layerId, excluded.candidateId, projectId);
    const afterRestoreState = resolveProjectSemanticPaint(getSemanticPaintState(), projectId);
    const restoredCandidates = detectUnpaintedRegions(
      lineArt,
      width,
      height,
      afterRestoreState.layers[layerId],
      { gapClosePx: 3 },
    );
    expect(restoredCandidates).toHaveLength(1);
    expect(restoredCandidates[0].candidateId).toBe(excluded.candidateId);
  });

  it("シナリオ 3: 保存→再読込→書き出し実画素（ハイライト非混入）→ Undo/Redo で元の色指定と見た目へ完全復帰する", async () => {
    const memoryStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
    semanticPaintActions.resetStore({ clearStorage: true });

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "永続化と書き出し検査",
      canvas: { width: 96, height: 64, fps: 30, backgroundHex: "#FFFFFF" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "仕上げレイヤー",
      kind: "solid_fill",
      fillHex: "#FFFFFF",
    });
    const layer = withLayer.layers[withLayer.layers.length - 1];

    const lineArt = createWhiteLineArtCanvas(96, 64);
    drawBlackBoxWithOptionalGap(lineArt, 96, 64, { x: 8, y: 8, w: 30, h: 30 }); // 主人公・服
    drawBlackBoxWithOptionalGap(lineArt, 96, 64, { x: 50, y: 8, w: 30, h: 30 }); // 未着色候補

    semanticPaintActions.applyGapClosingFloodFill(
      {
        layerId: layer.id,
        sourceRgba: lineArt,
        width: 96,
        height: 64,
        seedX: 20,
        seedY: 20,
        colorId: "sem_hero_clothes",
      },
      project.id,
    );

    // 色を変更 (#3B82F6 -> #F97316) し、塗り残しハイライト検査もオンにする
    semanticPaintActions.updateSwatchColor("sem_hero_clothes", "#F97316", project.id);
    const detected = semanticPaintActions.runUnpaintedInspection(
      { layerId: layer.id, sourceRgba: lineArt, width: 96, height: 64 },
      project.id,
    );
    expect(detected).toHaveLength(1);
    expect(getSemanticPaintState().inspection.active).toBe(true);

    // プレビューと書き出し相当の renderPhotoProToCanvas を呼び出し、ハイライト枠色 (#F43F5E / #F59E0B) が 1px も混入しないことを確認
    const renderSnapshot = () => {
      const harness = createPixelCanvasHarness(96, 64, lineArt);
      renderPhotoProToCanvas(harness.canvas, { ...withLayer, layers: [layer] }, new Map(), {
        bypassAdjustment: false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
      });
      return harness.buffer.data;
    };

    const previewWhileInspecting = renderSnapshot();
    expect(readRgbAt(previewWhileInspecting, 96, 20, 20)).toEqual([249, 115, 22]); // #F97316
    // 未着色ポケット（ハイライト枠対象）の内部・境界にも確認枠の色は一切混入しない
    expect(readRgbAt(previewWhileInspecting, 96, 64, 20)).toEqual([255, 255, 255]);
    expect(readRgbAt(previewWhileInspecting, 96, 51, 9)).toEqual([255, 255, 255]);

    // Undo -> 元の #3B82F6 に完全復帰、Redo -> 再び #F97316 へ
    const undone = semanticPaintActions.undo(project.id);
    expect(undone).not.toBeNull();
    expect(
      resolveProjectSemanticPaint(getSemanticPaintState(), project.id).palette.swatches.find(
        (s) => s.colorId === "sem_hero_clothes",
      )?.hex,
    ).toBe("#3B82F6");
    const afterUndoPixels = renderSnapshot();
    expect(readRgbAt(afterUndoPixels, 96, 20, 20)).toEqual([59, 130, 246]);

    semanticPaintActions.redo(project.id);
    expect(readRgbAt(renderSnapshot(), 96, 20, 20)).toEqual([249, 115, 22]);

    // localStorage 永続化後にメモリ状態を完全破棄して再読込（再開）しても色と紐づけがそのまま保たれる
    expect(memoryStorage.getItem(PHOTO_SEMANTIC_PAINT_STORAGE_KEY)).toBeTruthy();
    semanticPaintActions.resetStore({ clearStorage: false });
    semanticPaintActions.hydrateFromStorage();

    const reloaded = resolveProjectSemanticPaint(getSemanticPaintState(), project.id);
    expect(reloaded.palette.swatches.find((s) => s.colorId === "sem_hero_clothes")?.hex).toBe(
      "#F97316",
    );
    expect(reloaded.layers[layer.id]?.regions).toHaveLength(1);
    expect(readRgbAt(renderSnapshot(), 96, 20, 20)).toEqual([249, 115, 22]);
  });

  it("シナリオ 4: 設定資料の色改訂でも承認済みの話と回想用カット個別色は保たれ、設定資料を使わない作品でも従来の色見本が使える", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "シリーズ作品と単独作品",
      canvas: { width: 96, height: 64, fps: 30, backgroundHex: "#FFFFFF" },
    });
    const s1 = await client.addLayer({
      projectId: project.id,
      name: "第2話 作業中カット",
      kind: "solid_fill",
      fillHex: "#FFFFFF",
    });
    const s2 = await client.addLayer({
      projectId: project.id,
      name: "第1話 承認済みカット",
      kind: "solid_fill",
      fillHex: "#FFFFFF",
    });
    const s3 = await client.addLayer({
      projectId: project.id,
      name: "第2話 回想シーン",
      kind: "solid_fill",
      fillHex: "#FFFFFF",
    });
    const editingLayer = s1.layers[s1.layers.length - 1];
    const approvedLayer = s2.layers[s2.layers.length - 1];
    const flashbackLayer = s3.layers[s3.layers.length - 1];

    // 任意で作品設定資料の採用版 v1 を紐づけ
    semanticPaintActions.linkSettingDocument("キャラクター色指定書", "採用版 v1", project.id);

    const lineArt = createWhiteLineArtCanvas(96, 64);
    drawBlackBoxWithOptionalGap(lineArt, 96, 64, { x: 12, y: 12, w: 36, h: 36 });

    for (const targetLayer of [editingLayer, approvedLayer, flashbackLayer]) {
      semanticPaintActions.applyGapClosingFloodFill(
        {
          layerId: targetLayer.id,
          sourceRgba: lineArt,
          width: 96,
          height: 64,
          seedX: 28,
          seedY: 28,
          colorId: "sem_hero_clothes",
        },
        project.id,
      );
    }

    // 第1話カットを承認済みとして固定し、回想シーンカットには回想用のセピア色 (#9A7B56) を指定
    semanticPaintActions.setLayerApprovalStatus(approvedLayer.id, "approved", project.id);
    semanticPaintActions.setLayerCutColorOverride(
      flashbackLayer.id,
      "sem_hero_clothes",
      { hex: "#9A7B56", label: "回想用" },
      project.id,
    );

    // 設定資料の指定色を改訂（採用版 v2: #10B981）
    semanticPaintActions.updateSwatchColor("sem_hero_clothes", "#10B981", project.id, {
      revisionLabel: "採用版 v2",
    });

    const latest = resolveProjectSemanticPaint(getSemanticPaintState(), project.id);
    expect(latest.palette.settingRevision).toBe("採用版 v2");

    const compositeLayer = (layerId: string) => {
      const buf = new Uint8ClampedArray(lineArt);
      applySemanticPaintToImageData(
        { width: 96, height: 64, data: buf },
        latest.palette,
        latest.layers[layerId],
        { preserveLineArt: true },
      );
      return buf;
    };

    // 作業中カットのみ改訂色 #10B981 (16, 185, 129) へ更新される
    expect(readRgbAt(compositeLayer(editingLayer.id), 96, 28, 28)).toEqual([16, 185, 129]);
    // 承認済みの話は承認時点の #3B82F6 (59, 130, 246) が保たれる
    expect(readRgbAt(compositeLayer(approvedLayer.id), 96, 28, 28)).toEqual([59, 130, 246]);
    // 回想シーンは回想用個別色 #9A7B56 (154, 123, 86) が保たれる
    expect(readRgbAt(compositeLayer(flashbackLayer.id), 96, 28, 28)).toEqual([154, 123, 86]);

    // 設定資料を使わない別作品でも、従来の色見本（ColorSwatchesPanel）と部位別パネルが両方そのまま動作する
    const standaloneStudio = buildMockStudioController(s3);
    const brandSwatch = colorSwatchesActions.addCustomSwatch("#FFD600", "従来スウォッチ黄");
    expect(brandSwatch.hex).toBe("#FFD600");

    const traditionalHtml = renderToStaticMarkup(
      createElement(ColorSwatchesPanel, {
        studio: standaloneStudio,
        layer: editingLayer,
        initialOpen: true,
      }),
    );
    expect(traditionalHtml).toContain("スウォッチ・配色パレット");
    expect(traditionalHtml).toContain("定番パレット");

    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: standaloneStudio,
        initialSemanticPaintOpen: true,
      }),
    );
    expect(inspectorHtml).toContain("部位別色見本・隙間閉じ塗り");
    expect(inspectorHtml).toContain("主人公・服");
    expect(inspectorHtml).toContain("未着色候補を検出");

    const panelHtml = renderToStaticMarkup(
      createElement(SemanticPaintPanel, {
        projectId: "standalone_no_setting_doc",
        layerId: editingLayer.id,
        layerName: editingLayer.name,
      }),
    );
    expect(panelHtml).toContain("人物・部位ごとの色見本");
    expect(panelHtml).toContain("線の隙間閉じ");
  });
});
