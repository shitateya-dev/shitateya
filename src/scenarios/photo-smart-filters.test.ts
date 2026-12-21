import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SmartFiltersPanel } from "../features/inspector/SmartFiltersPanel";
import {
  addSmartFilter,
  applyDenoise,
  applyFilmGrain,
  applyGradientMap,
  applyMotionBlur,
  applySmartFilterStack,
  applyUnsharpMask,
  applyVignette,
  createEmptySmartFilterStack,
  duplicateSmartFilter,
  GRADIENT_MAP_PRESETS,
  getGradientMapPreset,
  moveSmartFilter,
  removeSmartFilter,
  SMART_FILTER_CATALOG,
  type SmartFilterStack,
  setSmartFilterStackBypass,
  toggleSmartFilterEnabled,
  updateSmartFilterEntry,
} from "../features/photo/smartFilterMath";

function createStepEdgeImage(
  width: number,
  height: number,
  leftValue: number,
  rightValue: number,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const splitX = Math.floor(width / 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = x < splitX ? leftValue : rightValue;
      const idx = (y * width + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function createUniformImage(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < width * height; p += 1) {
    const idx = p * 4;
    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = 255;
  }
  return rgba;
}

function createNoisyImageWithStepEdge(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const splitX = Math.floor(width / 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const base = x < splitX ? 55 : 200;
      // High-frequency deterministic checkerboard + pseudo-random salt/pepper noise
      const hash = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      const noise = ((hash % 49) - 24) * ((x + y) % 2 === 0 ? 1 : -1);
      const val = Math.max(0, Math.min(255, base + noise));
      const idx = (y * width + x) * 4;
      rgba[idx] = val;
      rgba[idx + 1] = val;
      rgba[idx + 2] = val;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function createHorizontalGradientImage(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = Math.round((x / Math.max(1, width - 1)) * 255);
      const idx = (y * width + x) * 4;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function measureRegionVariance(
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
      sum += rgba[(y * width + x) * 4];
      count += 1;
    }
  }
  const mean = sum / Math.max(1, count);
  let sqSum = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const d = rgba[(y * width + x) * 4] - mean;
      sqSum += d * d;
    }
  }
  return sqSum / Math.max(1, count);
}

function pixelLuma(rgba: Uint8ClampedArray, width: number, x: number, y: number): number {
  const idx = (y * width + x) * 4;
  return 0.2126 * rgba[idx] + 0.7152 * rgba[idx + 1] + 0.0722 * rgba[idx + 2];
}

describe("Issue #151: Photoshop 級非破壊スマートフィルタースタック 利用者シナリオ", () => {
  it("シナリオ 1: アンシャープマスク適用で境界コントラスト（エッジ勾配）が上昇し、無効化で元ピクセルへ完全一致する", () => {
    const width = 32;
    const height = 16;
    const source = createStepEdgeImage(width, height, 90, 170);
    const snapshotBefore = new Uint8ClampedArray(source);
    const midY = 8;
    const splitX = width / 2;

    // 元画像の境界勾配 (170 - 90 = 80)
    const originalGradient =
      source[(midY * width + splitX) * 4] - source[(midY * width + (splitX - 1)) * 4];
    expect(originalGradient).toBe(80);

    // スタックにアンシャープマスクを追加して適用
    let stack = createEmptySmartFilterStack();
    stack = addSmartFilter(stack, "unsharp_mask", "usm-1");
    const usmEntry = stack.filters[0];
    if (usmEntry.kind !== "unsharp_mask") throw new Error("unexpected kind");
    stack = updateSmartFilterEntry(stack, {
      ...usmEntry,
      params: { amount: 200, radius: 2.0, threshold: 0 },
    });

    const sharpened = applySmartFilterStack(source, width, height, stack);

    // 入力バッファ自体は非破壊のまま保持される
    expect(source).toEqual(snapshotBefore);

    // エッジ境界の明側がより明るく、暗側がより暗くなり境界勾配が明確に上昇する
    const darkEdgeAfter = sharpened[(midY * width + (splitX - 1)) * 4];
    const brightEdgeAfter = sharpened[(midY * width + splitX) * 4];
    const sharpenedGradient = brightEdgeAfter - darkEdgeAfter;
    expect(darkEdgeAfter).toBeLessThan(90);
    expect(brightEdgeAfter).toBeGreaterThan(170);
    expect(sharpenedGradient).toBeGreaterThan(originalGradient + 25);

    // しきい値を高く設定すると微小段差はシャープ化されず保護される
    const subtleEdge = createStepEdgeImage(width, height, 120, 126);
    const subtleThresholded = applyUnsharpMask(subtleEdge, width, height, {
      amount: 200,
      radius: 2.0,
      threshold: 20,
    });
    expect(subtleThresholded).toEqual(subtleEdge);

    // 目玉トグルでアンシャープマスクを無効化すると元ピクセルへビット単位で完全一致する
    const disabledStack = toggleSmartFilterEnabled(stack, "usm-1", false);
    const restored = applySmartFilterStack(source, width, height, disabledStack);
    expect(restored).toEqual(source);
  });

  it("シナリオ 2: ノイズ軽減で高周波ノイズ分散が低下し、周辺減光で四隅が中央より暗くなる", () => {
    const width = 40;
    const height = 24;
    const noisy = createNoisyImageWithStepEdge(width, height);

    // 平坦領域（左半分の内側）の高周波ノイズ分散を計測
    const rawVarianceLeft = measureRegionVariance(noisy, width, 2, 16, 2, 22);
    const rawVarianceRight = measureRegionVariance(noisy, width, 24, 38, 2, 22);
    expect(rawVarianceLeft).toBeGreaterThan(80);
    expect(rawVarianceRight).toBeGreaterThan(80);

    const denoised = applyDenoise(noisy, width, height, {
      strength: 75,
      spatialRadius: 2,
    });

    const denoisedVarianceLeft = measureRegionVariance(denoised, width, 2, 16, 2, 22);
    const denoisedVarianceRight = measureRegionVariance(denoised, width, 24, 38, 2, 22);

    // ノイズ軽減により左右平坦部の高周波ノイズ分散が大幅に低下する
    expect(denoisedVarianceLeft).toBeLessThan(rawVarianceLeft * 0.4);
    expect(denoisedVarianceRight).toBeLessThan(rawVarianceRight * 0.4);

    // バイラテラル近似により左右領域間の大きな明暗境界（55 vs 200）は潰れず維持される
    const edgeContrastAfter = denoised[(12 * width + 22) * 4] - denoised[(12 * width + 17) * 4];
    expect(edgeContrastAfter).toBeGreaterThan(100);

    // 周辺減光：均一なグレー画像に対して負の強さを適用すると四隅が中央より明確に暗くなる
    const uniform = createUniformImage(32, 32, 180, 180, 180);
    const vignetted = applyVignette(uniform, 32, 32, {
      amount: -70,
      midpoint: 45,
      roundness: 0,
      feather: 50,
      highlightProtection: 0,
    });

    const centerLuma = pixelLuma(vignetted, 32, 16, 16);
    const corners = [
      pixelLuma(vignetted, 32, 0, 0),
      pixelLuma(vignetted, 32, 31, 0),
      pixelLuma(vignetted, 32, 0, 31),
      pixelLuma(vignetted, 32, 31, 31),
    ];
    expect(centerLuma).toBeCloseTo(180, 0);
    for (const corner of corners) {
      expect(corner).toBeLessThan(centerLuma - 60);
    }

    // ハイライト保護を上げると明るい四隅の過度な暗転が和らぐ
    const brightUniform = createUniformImage(32, 32, 245, 245, 245);
    const noHp = applyVignette(brightUniform, 32, 32, {
      amount: -80,
      midpoint: 45,
      roundness: 0,
      feather: 50,
      highlightProtection: 0,
    });
    const withHp = applyVignette(brightUniform, 32, 32, {
      amount: -80,
      midpoint: 45,
      roundness: 0,
      feather: 50,
      highlightProtection: 100,
    });
    expect(pixelLuma(withHp, 32, 0, 0)).toBeGreaterThan(pixelLuma(noHp, 32, 0, 0) + 40);

    // 正の周辺光量（+60）では逆に四隅が中央より明るくなる
    const brightenedCorners = applyVignette(uniform, 32, 32, {
      amount: 60,
      midpoint: 45,
      roundness: 0,
      feather: 50,
      highlightProtection: 0,
    });
    expect(pixelLuma(brightenedCorners, 32, 0, 0)).toBeGreaterThan(
      pixelLuma(brightenedCorners, 32, 16, 16) + 20,
    );
  });

  it("シナリオ 3: グラデーションマップ＆フィルム粒子＆モーションブラーを積み上げ・順番入れ替え・複製・削除・バイパスできる", () => {
    const width = 32;
    const height = 24;
    const gradientSource = createHorizontalGradientImage(width, height);

    // 全 6 種のグラデーションマッププリセットが定義され、シネマティール＆オレンジで暗部が青緑・明部がオレンジ寄りになる
    expect(GRADIENT_MAP_PRESETS).toHaveLength(6);
    const tealOrange = getGradientMapPreset("cinema_teal_orange");
    const mapped = applyGradientMap(gradientSource, width, height, {
      presetId: tealOrange.id,
      stops: tealOrange.stops,
      strength: 100,
    });
    // 左端（暗部 luma=0）は B > R のティール寄り、右端（明部 luma=255）は R > B のオレンジ寄り
    expect(mapped[2]).toBeGreaterThan(mapped[0]);
    const rightIdx = (width - 1) * 4;
    expect(mapped[rightIdx]).toBeGreaterThan(mapped[rightIdx + 2] + 80);

    // フィルム粒子：同一シードで決定論的に完全再現され、モノクロ時は R=G=B、カラー時はチャンネル差が生まれる
    const grayCanvas = createUniformImage(24, 24, 128, 128, 128);
    const grainMonoA = applyFilmGrain(grayCanvas, 24, 24, {
      amount: 55,
      size: 1.5,
      monochrome: true,
      seed: 2026,
    });
    const grainMonoB = applyFilmGrain(grayCanvas, 24, 24, {
      amount: 55,
      size: 1.5,
      monochrome: true,
      seed: 2026,
    });
    expect(grainMonoA).toEqual(grainMonoB);
    expect(measureRegionVariance(grainMonoA, 24, 0, 24, 0, 24)).toBeGreaterThan(20);
    // モノクロ粒子なので各ピクセルの R=G=B が保たれる
    for (let p = 0; p < 24 * 24; p += 1) {
      const i = p * 4;
      expect(grainMonoA[i]).toBe(grainMonoA[i + 1]);
      expect(grainMonoA[i + 1]).toBe(grainMonoA[i + 2]);
    }
    // カラー粒子では RGB チャンネル差が生まれる
    const grainColor = applyFilmGrain(grayCanvas, 24, 24, {
      amount: 60,
      size: 1.0,
      monochrome: false,
      seed: 2026,
    });
    let chromaDiffCount = 0;
    for (let p = 0; p < 24 * 24; p += 1) {
      const i = p * 4;
      if (grainColor[i] !== grainColor[i + 1] || grainColor[i + 1] !== grainColor[i + 2]) {
        chromaDiffCount += 1;
      }
    }
    expect(chromaDiffCount).toBeGreaterThan(200);

    // モーションブラー：垂直境界に対して水平方向(0°)ブラーは境界を広げ、垂直方向(90°)ブラーは境界を保つ
    const verticalEdge = createStepEdgeImage(32, 16, 40, 220);
    const horizontalBlur = applyMotionBlur(verticalEdge, 32, 16, { angleDeg: 0, distance: 10 });
    const verticalBlur = applyMotionBlur(verticalEdge, 32, 16, { angleDeg: 90, distance: 10 });
    const hEdgeLeft = horizontalBlur[(8 * 32 + 15) * 4];
    const vEdgeLeft = verticalBlur[(8 * 32 + 15) * 4];
    expect(hEdgeLeft).toBeGreaterThan(70); // 水平ブラーで明部側が滲み込む
    expect(vEdgeLeft).toBe(40); // 垂直ブラーは垂直エッジを跨がないため変化しない

    // スタック操作：グラデーションマップ → フィルム粒子 → モーションブラーを積み上げ
    let stack = createEmptySmartFilterStack();
    stack = addSmartFilter(stack, "gradient_map", "gm-1");
    stack = addSmartFilter(stack, "film_grain", "fg-1");
    stack = addSmartFilter(stack, "motion_blur", "mb-1");
    expect(stack.filters.map((f) => f.id)).toEqual(["gm-1", "fg-1", "mb-1"]);

    // フィルム粒子を強めのカラー粒子に設定し、グラデーションマップとの順序差を明確にする
    const fgEntry = stack.filters[1];
    if (fgEntry.kind !== "film_grain") throw new Error("unexpected kind");
    stack = updateSmartFilterEntry(stack, {
      ...fgEntry,
      params: { amount: 65, size: 1, monochrome: false, seed: 42 },
    });

    const outOrderA = applySmartFilterStack(gradientSource, width, height, stack);

    // 順番入れ替え：フィルム粒子を先頭へ移動（フィルム粒子 → グラデーションマップ → モーションブラー）
    const reordered = moveSmartFilter(stack, "fg-1", "up");
    expect(reordered.filters.map((f) => f.id)).toEqual(["fg-1", "gm-1", "mb-1"]);
    const outOrderB = applySmartFilterStack(gradientSource, width, height, reordered);

    // 適用順序が変わると最終ピクセル結果も変化する（非可換スタック）
    let diffPixels = 0;
    for (let i = 0; i < outOrderA.length; i += 4) {
      if (
        outOrderA[i] !== outOrderB[i] ||
        outOrderA[i + 1] !== outOrderB[i + 1] ||
        outOrderA[i + 2] !== outOrderB[i + 2]
      ) {
        diffPixels += 1;
      }
    }
    expect(diffPixels).toBeGreaterThan(50);

    // 複製と削除が他のフィルターへ影響せず実行できる
    const duplicated = duplicateSmartFilter(reordered, "gm-1", "gm-2");
    expect(duplicated.filters.map((f) => f.id)).toEqual(["fg-1", "gm-1", "gm-2", "mb-1"]);
    const afterRemove = removeSmartFilter(duplicated, "gm-2");
    expect(afterRemove.filters.map((f) => f.id)).toEqual(["fg-1", "gm-1", "mb-1"]);

    // 全体バイパスをオンにするとスタック設定を保持したまま元画像へ完全に戻る
    const bypassed = setSmartFilterStackBypass(afterRemove, true);
    expect(bypassed.filters).toHaveLength(3);
    const bypassedPixels = applySmartFilterStack(gradientSource, width, height, bypassed);
    expect(bypassedPixels).toEqual(gradientSource);
  });

  it("シナリオ 4: SmartFiltersPanel の SSR 描画で追加メニュー 6 種・全フィルターカード操作・プリセットスウォッチ・全体バイパスが表示される", () => {
    const noop = () => {};

    // 1. 空状態 + 追加メニュー展開時の SSR
    const emptyStack = createEmptySmartFilterStack();
    const emptyMarkup = renderToStaticMarkup(
      createElement(SmartFiltersPanel, {
        stack: emptyStack,
        onChange: noop,
        layerName: "ポートレート背景",
        defaultAddMenuOpen: true,
      }),
    );
    expect(emptyMarkup).toContain('data-testid="smart-filters-panel"');
    expect(emptyMarkup).toContain("スマートフィルター");
    expect(emptyMarkup).toContain("ポートレート背景");
    expect(emptyMarkup).toContain("＋フィルター追加");
    expect(emptyMarkup).toContain('data-testid="smart-filters-add-menu"');
    expect(emptyMarkup).toContain('data-testid="smart-filters-empty"');
    for (const meta of SMART_FILTER_CATALOG) {
      expect(emptyMarkup).toContain(`data-add-smart-filter="${meta.kind}"`);
      expect(emptyMarkup).toContain(meta.label);
    }

    // 2. 全 6 種フィルター積み上げ＋全体バイパス ON 状態の SSR
    let fullStack: SmartFilterStack = createEmptySmartFilterStack();
    for (const meta of SMART_FILTER_CATALOG) {
      fullStack = addSmartFilter(fullStack, meta.kind, `card-${meta.kind}`);
    }
    fullStack = toggleSmartFilterEnabled(fullStack, "card-denoise", false);
    fullStack = setSmartFilterStackBypass(fullStack, true);

    const fullMarkup = renderToStaticMarkup(
      createElement(SmartFiltersPanel, {
        stack: fullStack,
        onChange: noop,
        layerName: "サムネイル主役レイヤー",
      }),
    );

    expect(fullMarkup).toContain('data-testid="smart-filters-bypass-toggle"');
    expect(fullMarkup).toContain("バイパス中");
    expect(fullMarkup).toContain('data-testid="smart-filters-bypass-banner"');
    expect(fullMarkup).toContain("5/6");

    // 各フィルターカード（目玉・上下移動・複製・削除）が全て描画される
    for (const meta of SMART_FILTER_CATALOG) {
      const id = `card-${meta.kind}`;
      expect(fullMarkup).toContain(`data-smart-filter-card="${id}"`);
      expect(fullMarkup).toContain(`data-smart-filter-toggle="${id}"`);
      expect(fullMarkup).toContain(`data-smart-filter-move-up="${id}"`);
      expect(fullMarkup).toContain(`data-smart-filter-move-down="${id}"`);
      expect(fullMarkup).toContain(`data-smart-filter-duplicate="${id}"`);
      expect(fullMarkup).toContain(`data-smart-filter-delete="${id}"`);
    }

    // 各フィルター固有の主要パラメータ UI & グラデーションマップ 6 プリセットスウォッチを確認
    expect(fullMarkup).toContain("しきい値");
    expect(fullMarkup).toContain("空間半径");
    expect(fullMarkup).toContain("モノクロ粒子");
    expect(fullMarkup).toContain("ハイライト保護");
    expect(fullMarkup).toContain("角度");
    expect(fullMarkup).toContain("距離");
    for (const preset of GRADIENT_MAP_PRESETS) {
      expect(fullMarkup).toContain(`data-gradient-preset="${preset.id}"`);
      expect(fullMarkup).toContain(preset.label);
    }
  });
});
