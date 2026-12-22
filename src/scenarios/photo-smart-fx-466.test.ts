import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { SmartFiltersPanel } from "../features/inspector/SmartFiltersPanel";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { type PixelBufferLike, renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  PHOTO_SMART_FILTERS_STORAGE_KEY,
  photoProActions,
  resolveProjectSmartFilters,
} from "../features/photo/photoProStore";
import {
  addSmartFilter,
  applyChromaticAberration,
  applyHalftoneScreen,
  applySmartFilterStack,
  applyTiltShiftBlur,
  CHROMATIC_ABERRATION_PRESETS,
  createEmptySmartFilterStack,
  deserializeSmartFilterStack,
  getChromaticAberrationPreset,
  getHalftonePreset,
  getTiltShiftPreset,
  HALFTONE_PRESETS,
  moveSmartFilter,
  SMART_FILTER_CATALOG,
  type SmartFilterStack,
  serializeSmartFilterStack,
  TILT_SHIFT_PRESETS,
  toggleSmartFilterEnabled,
  updateSmartFilterEntry,
} from "../features/photo/smartFilterMath";
import {
  createDefaultSnsVariants,
  renderSnsVariantImageData,
} from "../features/photo/snsBatchExportEngine";

function createVerticalStripesImage(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = x % 4 < 2 ? 236 : 24;
      const idx = (y * width + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function createSmoothGradientImage(
  width: number,
  height: number,
  colorful: boolean,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const ty = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x += 1) {
      const tx = x / Math.max(1, width - 1);
      const idx = (y * width + x) * 4;
      if (colorful) {
        rgba[idx] = Math.round(35 + tx * 200);
        rgba[idx + 1] = Math.round(45 + ty * 185);
        rgba[idx + 2] = Math.round(220 - tx * 165);
      } else {
        const v = Math.round(tx * 255);
        rgba[idx] = v;
        rgba[idx + 1] = v;
        rgba[idx + 2] = v;
      }
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function createVerticalBarsGrayImage(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const center = Math.floor(width / 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // Crisp white vertical bars at left periphery, right periphery, and a vertical edge crossing exact optical center
      const isWhiteBar =
        (x >= 6 && x <= 10) ||
        (x >= center && x <= center + 8) ||
        (x >= width - 11 && x <= width - 7);
      const v = isWhiteBar ? 245 : 15;
      const idx = (y * width + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function measureHorizontalEdgeEnergy(
  rgba: Uint8ClampedArray,
  width: number,
  yStart: number,
  yEnd: number,
): number {
  let sum = 0;
  let count = 0;
  for (let y = yStart; y < yEnd; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i0 = (y * width + x) * 4;
      const i1 = (y * width + (x + 1)) * 4;
      sum += Math.abs(rgba[i1] - rgba[i0]);
      count += 1;
    }
  }
  return sum / Math.max(1, count);
}

function measureLocalLumaVariance(
  rgba: Uint8ClampedArray,
  width: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): number {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * width + x) * 4;
      const luma = 0.2126 * rgba[idx] + 0.7152 * rgba[idx + 1] + 0.0722 * rgba[idx + 2];
      sum += luma;
      count += 1;
    }
  }
  const mean = sum / Math.max(1, count);
  let sq = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * width + x) * 4;
      const luma = 0.2126 * rgba[idx] + 0.7152 * rgba[idx + 1] + 0.0722 * rgba[idx + 2];
      const d = luma - mean;
      sq += d * d;
    }
  }
  return sq / Math.max(1, count);
}

function maxAbsRbDiffInColumns(
  rgba: Uint8ClampedArray,
  width: number,
  xStart: number,
  xEnd: number,
  yStart: number,
  yEnd: number,
): number {
  let maxDiff = 0;
  for (let y = yStart; y < yEnd; y += 1) {
    for (let x = xStart; x < xEnd; x += 1) {
      const idx = (y * width + x) * 4;
      const diff = Math.abs(rgba[idx] - rgba[idx + 2]);
      if (diff > maxDiff) maxDiff = diff;
    }
  }
  return maxDiff;
}

function countChangedPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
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

function installMemoryLocalStorage(): Map<string, string> {
  const map = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
    get length() {
      return map.size;
    },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return map;
}

afterEach(() => {
  photoProActions.resetPhotoProState();
});

describe("Issue #466: 非破壊チルトシフト部分ボケ・網点ハーフトーン・放射状レンズ色収差 利用者シナリオ", () => {
  it("シナリオ 1 (tilt_shift): 縦縞画像の中央ピント帯は高周波コントラストを 100% 維持し、帯外の上下領域のみ有意にぼける", () => {
    const width = 64;
    const height = 64;
    const stripes = createVerticalStripesImage(width, height);
    const snapshot = new Uint8ClampedArray(stripes);

    const rawCenterContrast = measureHorizontalEdgeEnergy(stripes, width, 28, 36);
    const rawTopContrast = measureHorizontalEdgeEnergy(stripes, width, 2, 10);
    const rawBottomContrast = measureHorizontalEdgeEnergy(stripes, width, 54, 62);
    expect(rawCenterContrast).toBeGreaterThan(100);
    expect(rawTopContrast).toBeGreaterThan(100);
    expect(rawBottomContrast).toBeGreaterThan(100);

    const miniPreset = getTiltShiftPreset("miniature_horizontal");
    const blurred = applyTiltShiftBlur(stripes, width, height, miniPreset.params);

    // 入力バッファは非破壊で不変
    expect(stripes).toEqual(snapshot);

    const centerContrast = measureHorizontalEdgeEnergy(blurred, width, 28, 36);
    const topContrast = measureHorizontalEdgeEnergy(blurred, width, 2, 10);
    const bottomContrast = measureHorizontalEdgeEnergy(blurred, width, 54, 62);

    // ピント帯中央は元画像と完全同一で鮮明なまま
    expect(centerContrast).toBe(rawCenterContrast);
    // 帯外（上下）の高周波コントラストは大幅に低下（ボケが実画素に反映）
    expect(topContrast).toBeLessThan(rawTopContrast * 0.25);
    expect(bottomContrast).toBeLessThan(rawBottomContrast * 0.25);

    // 縦帯フォーカスプリセット（angleDeg=90）に切り替えると、上下の端でも中央列が鮮明に残る
    const verticalPreset = getTiltShiftPreset("vertical_band");
    const verticalBlurred = applyTiltShiftBlur(stripes, width, height, verticalPreset.params);
    const centerColPixelTop = verticalBlurred[(4 * width + 32) * 4];
    const origPixelTop = stripes[(4 * width + 32) * 4];
    expect(centerColPixelTop).toBe(origPixelTop);

    // strength=0 は完全無変化
    const zeroStrength = applyTiltShiftBlur(stripes, width, height, {
      ...miniPreset.params,
      strength: 0,
    });
    expect(zeroStrength).toEqual(stripes);
  });

  it("シナリオ 2 (halftone): モノクロ網点・CMYK 印刷網点・2色ポスター網点で明確なドット変調が生成され、strength=0 や無効時は完全無変化", () => {
    const width = 64;
    const height = 48;
    const grayGrad = createSmoothGradientImage(width, height, false);
    const colorGrad = createSmoothGradientImage(width, height, true);

    // 平坦な中間調帯（x=24..40）の元分散は小さい
    const rawMidVariance = measureLocalLumaVariance(grayGrad, width, 24, 40, 8, 40);
    expect(rawMidVariance).toBeLessThan(400);

    // 1. モノクロコミック網点
    const comicPreset = getHalftonePreset("comic_mono");
    const monoOut = applyHalftoneScreen(grayGrad, width, height, comicPreset.params);
    const monoMidVariance = measureLocalLumaVariance(monoOut, width, 24, 40, 8, 40);
    // 網点ドット構造（黒ドットと白紙の明暗変調）で局所輝度分散が大幅に増大する
    expect(monoMidVariance).toBeGreaterThan(rawMidVariance * 8);
    // モノクロ網点なので全画素 R=G=B
    for (let p = 0; p < width * height; p += 1) {
      const i = p * 4;
      expect(monoOut[i]).toBe(monoOut[i + 1]);
      expect(monoOut[i + 1]).toBe(monoOut[i + 2]);
    }

    // 2. 雑誌 CMYK 印刷網点（C/M/Y/K の 15°/75°/0°/45° ロゼット構造）
    const cmykPreset = getHalftonePreset("magazine_cmyk");
    const cmykOut = applyHalftoneScreen(colorGrad, width, height, cmykPreset.params);
    const rawColorMidVar = measureLocalLumaVariance(colorGrad, width, 20, 44, 8, 40);
    const cmykMidVar = measureLocalLumaVariance(cmykOut, width, 20, 44, 8, 40);
    expect(cmykMidVar).toBeGreaterThan(rawColorMidVar * 4);

    // CMYK 版ごとの角度差によりカラー画素で RGB チャンネル分離（印刷カラー網点）が維持される
    let colorfulDots = 0;
    for (let p = 0; p < width * height; p += 1) {
      const i = p * 4;
      if (Math.abs(cmykOut[i] - cmykOut[i + 2]) > 30) {
        colorfulDots += 1;
      }
    }
    expect(colorfulDots).toBeGreaterThan(500);

    // 3. 2色ポスター網点（duotone）
    const popPreset = getHalftonePreset("pop_art_strong");
    const duotoneOut = applyHalftoneScreen(grayGrad, width, height, popPreset.params);
    expect(countChangedPixels(monoOut, duotoneOut)).toBeGreaterThan(1000);

    // 4. strength=0 およびスタック無効時はビット単位で完全無変化
    const zeroStrength = applyHalftoneScreen(colorGrad, width, height, {
      ...cmykPreset.params,
      strength: 0,
    });
    expect(zeroStrength).toEqual(colorGrad);

    let disabledStack = addSmartFilter(createEmptySmartFilterStack(), "halftone", "ht-off");
    disabledStack = toggleSmartFilterEnabled(disabledStack, "ht-off", false);
    expect(applySmartFilterStack(colorGrad, width, height, disabledStack)).toEqual(colorGrad);
  });

  it("シナリオ 3 (chromatic_aberration): 白黒縦エッジ画像で放射状モードは中心部の R-B 差を 0 付近に保ちつつ外周エッジで R/B チャンネル分離を生む", () => {
    const width = 64;
    const height = 48;
    const bars = createVerticalBarsGrayImage(width, height);
    const midY0 = 16;
    const midY1 = 32;

    // 元画像は完全グレースケールなので中心も外周も R-B 差は 0
    expect(maxAbsRbDiffInColumns(bars, width, 28, 36, midY0, midY1)).toBe(0);
    expect(maxAbsRbDiffInColumns(bars, width, 3, 14, midY0, midY1)).toBe(0);
    expect(maxAbsRbDiffInColumns(bars, width, 50, 61, midY0, midY1)).toBe(0);

    // 1. 放射状モード（レトロ広角周辺色ずれ）
    const radialPreset = getChromaticAberrationPreset("retro_wide_fringe");
    const radialOut = applyChromaticAberration(bars, width, height, radialPreset.params);

    // 中心部エッジ（x=31..32, y=23..24）はピントを崩さず R-B 差がほぼ 0
    const centerRbDiff = maxAbsRbDiffInColumns(radialOut, width, 31, 33, 23, 25);
    expect(centerRbDiff).toBeLessThanOrEqual(4);

    // 左右外周の縦エッジでは明確な R/B チャンネル分離が観測される
    const leftEdgeRbDiff = maxAbsRbDiffInColumns(radialOut, width, 2, 16, midY0, midY1);
    const rightEdgeRbDiff = maxAbsRbDiffInColumns(radialOut, width, 48, 62, midY0, midY1);
    expect(leftEdgeRbDiff).toBeGreaterThan(100);
    expect(rightEdgeRbDiff).toBeGreaterThan(100);

    // G チャネルと Alpha は全画素で基準として維持される
    for (let p = 0; p < width * height; p += 1) {
      const i = p * 4;
      expect(radialOut[i + 1]).toBe(bars[i + 1]);
      expect(radialOut[i + 3]).toBe(bars[i + 3]);
    }

    // 2. 横ずれグリッチモード（linear）では中心の縦エッジにも均一に R/B 分離が発生する
    const linearPreset = getChromaticAberrationPreset("cyber_linear_glitch");
    const linearOut = applyChromaticAberration(bars, width, height, linearPreset.params);
    const linearCenterRbDiff = maxAbsRbDiffInColumns(linearOut, width, 24, 40, midY0, midY1);
    expect(linearCenterRbDiff).toBeGreaterThan(120);

    // 3. amountPx=0 および strength=0 は完全無変化
    expect(
      applyChromaticAberration(bars, width, height, { ...radialPreset.params, amountPx: 0 }),
    ).toEqual(bars);
    expect(
      applyChromaticAberration(bars, width, height, { ...radialPreset.params, strength: 0 }),
    ).toEqual(bars);
  });

  it("シナリオ 4 (統合パイプライン): 3 種を重ねたスマートフィルターの並べ替え・ON/OFF・Undo/Redo・保存復元・photoProRenderer＆SNS一括書き出しが完全一致する", async () => {
    const storageMap = installMemoryLocalStorage();

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Poster_SmartFx_466",
      canvas: { width: 640, height: 480, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "ポスター主役",
      kind: "image",
      sourcePath: "/samples/poster_hero.jpg",
    });

    const width = 48;
    const height = 36;
    const sourceData = createSmoothGradientImage(width, height, true);
    // 中央〜外周にエッジも混ぜて3フィルター全ての反応を観測しやすくする
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (x % 6 === 0) {
          const i = (y * width + x) * 4;
          sourceData[i] = 240;
          sourceData[i + 1] = 240;
          sourceData[i + 2] = 240;
        }
      }
    }

    // 1. ベースライン描画
    const baselineBuf: PixelBufferLike = {
      width,
      height,
      data: new Uint8ClampedArray(sourceData),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(baselineBuf), withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    const baselinePixels = new Uint8ClampedArray(baselineBuf.data);

    // 2. photoProStore 経由で 3 種の新規スマートフィルターを重ねる
    photoProActions.addSmartFilter("tilt_shift", withLayer.id, "fx-ts");
    photoProActions.addSmartFilter("halftone", withLayer.id, "fx-ht");
    photoProActions.addSmartFilter("chromatic_aberration", withLayer.id, "fx-ca");

    const stackBeforeReorder = resolveProjectSmartFilters(getPhotoProState(), withLayer.id);
    expect(stackBeforeReorder.filters.map((f) => f.kind)).toEqual([
      "tilt_shift",
      "halftone",
      "chromatic_aberration",
    ]);

    // ライブプレビュー描画と書き出しキャンバス描画の完全一致を検証
    const previewBuf: PixelBufferLike = {
      width,
      height,
      data: new Uint8ClampedArray(sourceData),
    };
    const exportBuf: PixelBufferLike = {
      width,
      height,
      data: new Uint8ClampedArray(sourceData),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(previewBuf), withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    renderPhotoProToCanvas(createMockCanvasFromBuffer(exportBuf), withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      smartFilters: resolveProjectSmartFilters(getPhotoProState(), withLayer.id),
    });
    expect(previewBuf.data).toEqual(exportBuf.data);
    expect(countChangedPixels(baselinePixels, previewBuf.data)).toBeGreaterThan(800);

    // SNS 一括書き出しエンジンへ渡した出力バッファもフィルター反映後の実画素を保持する
    const snsVariant = createDefaultSnsVariants()[0];
    const snsBaseline = renderSnsVariantImageData(
      { width, height, data: baselinePixels },
      { ...snsVariant, width: 64, height: 36, fitMode: "cover_crop" },
    );
    const snsFiltered = renderSnsVariantImageData(
      { width, height, data: exportBuf.data },
      { ...snsVariant, width: 64, height: 36, fitMode: "cover_crop" },
    );
    expect(countChangedPixels(snsBaseline.data, snsFiltered.data)).toBeGreaterThan(500);

    // 3. 並べ替え（halftone を末尾へ移動）で出力ピクセルが変化し、Undo/Redo で元順序へ戻る
    photoProActions.moveSmartFilter("fx-ht", "down", withLayer.id);
    const reorderedStack = resolveProjectSmartFilters(getPhotoProState(), withLayer.id);
    expect(reorderedStack.filters.map((f) => f.id)).toEqual(["fx-ts", "fx-ca", "fx-ht"]);

    const reorderedBuf: PixelBufferLike = {
      width,
      height,
      data: new Uint8ClampedArray(sourceData),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(reorderedBuf), withLayer, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    expect(countChangedPixels(previewBuf.data, reorderedBuf.data)).toBeGreaterThan(200);

    // Undo で並べ替え前の順序へ復帰、Redo で再び並べ替え後へ進む
    expect(photoProActions.canUndoSmartFilter(withLayer.id)).toBe(true);
    photoProActions.undoSmartFilter(withLayer.id);
    expect(
      resolveProjectSmartFilters(getPhotoProState(), withLayer.id).filters.map((f) => f.id),
    ).toEqual(["fx-ts", "fx-ht", "fx-ca"]);
    expect(photoProActions.canRedoSmartFilter(withLayer.id)).toBe(true);
    photoProActions.redoSmartFilter(withLayer.id);
    expect(
      resolveProjectSmartFilters(getPhotoProState(), withLayer.id).filters.map((f) => f.id),
    ).toEqual(["fx-ts", "fx-ca", "fx-ht"]);

    // 4. 個別 ON/OFF 切替＆シリアライズ保存・復元が完全一致
    photoProActions.toggleSmartFilterEnabled("fx-ht", false, withLayer.id);
    const toggledStack = resolveProjectSmartFilters(getPhotoProState(), withLayer.id);
    const serializedJson = serializeSmartFilterStack(toggledStack);
    const restoredFromJson = deserializeSmartFilterStack(serializedJson);
    expect(restoredFromJson).toEqual(toggledStack);
    expect(applySmartFilterStack(sourceData, width, height, restoredFromJson)).toEqual(
      applySmartFilterStack(sourceData, width, height, toggledStack),
    );

    // localStorage 永続化→メモリ初期化→ハイドレート復元の一致検証
    expect(storageMap.has(PHOTO_SMART_FILTERS_STORAGE_KEY)).toBe(true);
    photoProActions.resetPhotoProState({ clearStorage: false });
    expect(resolveProjectSmartFilters(getPhotoProState(), withLayer.id).filters).toHaveLength(0);
    photoProActions.hydrateSmartFiltersFromStorage();
    expect(resolveProjectSmartFilters(getPhotoProState(), withLayer.id)).toEqual(toggledStack);
  });

  it("シナリオ 5 (UI 統合): SmartFiltersPanel に 3 種の新規フィルターと日本語プリセット・モード切替が揃って描画される", () => {
    const noop = () => {};
    let stack: SmartFilterStack = createEmptySmartFilterStack();
    stack = addSmartFilter(stack, "tilt_shift", "ui-ts");
    stack = addSmartFilter(stack, "halftone", "ui-ht");
    stack = addSmartFilter(stack, "chromatic_aberration", "ui-ca");
    // デュオトーン色選択UIも描画されるよう halftone を duotone へ切替えた確認も別途実施
    const htEntry = stack.filters[1];
    if (htEntry.kind !== "halftone") throw new Error("unexpected kind");
    const duotoneStack = updateSmartFilterEntry(stack, {
      ...htEntry,
      params: { ...htEntry.params, mode: "duotone" },
    });
    const movedStack = moveSmartFilter(duotoneStack, "ui-ca", "up");

    const html = renderToStaticMarkup(
      createElement(SmartFiltersPanel, {
        stack: movedStack,
        onChange: noop,
        layerName: "YouTube サムネイル",
        defaultAddMenuOpen: true,
      }),
    );

    // カタログ追加メニューに 3 種が存在する
    expect(SMART_FILTER_CATALOG.some((c) => c.kind === "tilt_shift")).toBe(true);
    expect(SMART_FILTER_CATALOG.some((c) => c.kind === "halftone")).toBe(true);
    expect(SMART_FILTER_CATALOG.some((c) => c.kind === "chromatic_aberration")).toBe(true);
    expect(html).toContain('data-add-smart-filter="tilt_shift"');
    expect(html).toContain('data-add-smart-filter="halftone"');
    expect(html).toContain('data-add-smart-filter="chromatic_aberration"');

    // 各カード・日本語ラベル・プリセット・モードボタンが揃っている
    expect(html).toContain("チルトシフト部分ボケ");
    expect(html).toContain("網点ハーフトーン");
    expect(html).toContain("放射状レンズ色収差");
    expect(html).toContain("ピント位置");
    expect(html).toContain("ボケ半径");
    expect(html).toContain("網点サイズ");
    expect(html).toContain("インク色");
    expect(html).toContain("色ずれ量");
    expect(html).toContain("周辺減衰");

    for (const preset of TILT_SHIFT_PRESETS) {
      expect(html).toContain(`data-tilt-shift-preset="${preset.id}"`);
      expect(html).toContain(preset.label);
    }
    for (const preset of HALFTONE_PRESETS) {
      expect(html).toContain(`data-halftone-preset="${preset.id}"`);
      expect(html).toContain(preset.label);
    }
    for (const preset of CHROMATIC_ABERRATION_PRESETS) {
      expect(html).toContain(`data-chromatic-aberration-preset="${preset.id}"`);
      expect(html).toContain(preset.label);
    }
  });
});
