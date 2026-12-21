import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HistogramBuckets } from "../app/studioTypes";
import {
  BLEND_MODE_CATALOG,
  BLEND_MODE_GROUPS,
  blendRgb,
  getBlendModeByPsdKey,
  mapBlendModeToCanvasOperation,
  mapBlendModeToCssMixBlendMode,
  type ProBlendModeId,
  resolveBlendMode,
} from "../features/inspector/blendModeCatalog";
import {
  applyAutoLevelsToState,
  applyHslMixerToRgb,
  applyLevelsToRgb,
  buildLevelsLut,
  computeAutoLevelsFromHistogram,
  computeHslBandWeight,
  createDefaultHslMixerState,
  createDefaultLevelsChannel,
  createDefaultLevelsState,
  evaluateLevelsChannel,
  gammaToMidtoneRatio,
  HSL_CHROMATIC_BANDS,
  HSL_COLOR_BANDS,
  hslToRgb,
  isHslMixerNeutral,
  isLevelsStateNeutral,
  LEVELS_CHANNELS,
  midtoneRatioToGamma,
  PhotoLevelsHslPanel,
  resetHslBand,
  rgbToHsl,
  updateHslBand,
} from "../features/inspector/PhotoLevelsHslPanel";

function createHistogramFromRange(minBin: number, maxBin: number): HistogramBuckets {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);
  let maxCount = 0;

  for (let i = minBin; i <= maxBin; i += 1) {
    // Triangular distribution peaking at midpoint
    const mid = (minBin + maxBin) / 2;
    const halfSpan = Math.max(1, (maxBin - minBin) / 2);
    const weight = Math.max(10, Math.round(1000 * (1 - Math.abs(i - mid) / (halfSpan + 1))));
    r[i] = weight;
    g[i] = weight;
    b[i] = weight;
    luma[i] = weight;
    maxCount = Math.max(maxCount, weight);
  }

  return {
    r,
    g,
    b,
    luma,
    maxCount,
    shadowClipped: false,
    highlightClipped: false,
    meanRgb: [
      Math.round((minBin + maxBin) / 2),
      Math.round((minBin + maxBin) / 2),
      Math.round((minBin + maxBin) / 2),
    ],
  };
}

function rec601Luminance(rgb: readonly [number, number, number]): number {
  return 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
}

function w3cSaturation(rgb: readonly [number, number, number]): number {
  return Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]);
}

describe("Issue #92: Photoshop 級 16+ ブレンドモード・レベル補正・8色 HSL ミキサー 利用者シナリオ", () => {
  it("シナリオ 1: レベル補正の黒点/白点詰め・ガンマ調整による輝度変化＆自動レベル補正のコントラスト拡張", () => {
    const initial = createDefaultLevelsState();
    expect(isLevelsStateNeutral(initial)).toBe(true);

    // ニュートラル時は入力ピクセルをそのまま返す
    const samplePixel: [number, number, number] = [0.25, 0.5, 0.78];
    const identityOut = applyLevelsToRgb(samplePixel, initial);
    expect(identityOut[0]).toBeCloseTo(samplePixel[0], 5);
    expect(identityOut[1]).toBeCloseTo(samplePixel[1], 5);
    expect(identityOut[2]).toBeCloseTo(samplePixel[2], 5);

    // 黒点 (40) と白点 (215) を詰めると、黒点以下は 0・白点以上は 1 へクリップし中間コントラストが広がる
    const tightened = {
      ...createDefaultLevelsChannel(),
      inputBlack: 40,
      inputWhite: 215,
    };
    expect(evaluateLevelsChannel(30 / 255, tightened)).toBe(0);
    expect(evaluateLevelsChannel(225 / 255, tightened)).toBe(1);
    const darkSpread = evaluateLevelsChannel(75 / 255, tightened);
    const brightSpread = evaluateLevelsChannel(180 / 255, tightened);
    expect(darkSpread).toBeLessThan(75 / 255);
    expect(brightSpread).toBeGreaterThan(180 / 255);
    expect(brightSpread - darkSpread).toBeGreaterThan((180 - 75) / 255);

    // 中間調ガンマ：gamma > 1 で中間調が明るくなり、gamma < 1 で暗くなる
    const brightMid = evaluateLevelsChannel(0.5, { ...createDefaultLevelsChannel(), gamma: 1.8 });
    const neutralMid = evaluateLevelsChannel(0.5, createDefaultLevelsChannel());
    const darkMid = evaluateLevelsChannel(0.5, { ...createDefaultLevelsChannel(), gamma: 0.5 });
    expect(brightMid).toBeGreaterThan(neutralMid);
    expect(darkMid).toBeLessThan(neutralMid);
    expect(brightMid).toBeCloseTo(0.5 ** (1 / 1.8), 5);
    expect(darkMid).toBeCloseTo(0.5 ** (1 / 0.5), 5);

    // ガンマ ⇔ 中間調スライダー位置の往復変換
    expect(gammaToMidtoneRatio(1)).toBeCloseTo(0.5, 4);
    expect(midtoneRatioToGamma(0.5)).toBeCloseTo(1, 2);
    for (const g of [0.25, 0.5, 1.0, 1.75, 3.5]) {
      expect(midtoneRatioToGamma(gammaToMidtoneRatio(g))).toBeCloseTo(g, 1);
    }

    // 出力レンジ制限（マット仕上げ：黒を持ち上げ白を抑える）
    const matteOutput = {
      ...createDefaultLevelsChannel(),
      outputBlack: 25,
      outputWhite: 230,
    };
    expect(evaluateLevelsChannel(0, matteOutput)).toBeCloseTo(25 / 255, 5);
    expect(evaluateLevelsChannel(1, matteOutput)).toBeCloseTo(230 / 255, 5);

    // チャンネル別 + マスターの合成適用および 256-entry LUT 整合性
    const perChannelState = {
      ...initial,
      r: { ...createDefaultLevelsChannel(), gamma: 1.5 },
      b: { ...createDefaultLevelsChannel(), gamma: 0.7 },
      rgb: tightened,
    };
    const graded = applyLevelsToRgb([0.5, 0.5, 0.5], perChannelState);
    expect(graded[0]).toBeGreaterThan(graded[1]);
    expect(graded[2]).toBeLessThan(graded[1]);

    const lut = buildLevelsLut(perChannelState);
    expect(lut.r[128]).toBeGreaterThan(lut.g[128]);
    expect(lut.b[128]).toBeLessThan(lut.g[128]);

    // ワンクリック「自動レベル補正」：低コントラスト [64..192] 分布から黒点・白点を検出しコントラストを拡張する
    const lowContrastHist = createHistogramFromRange(64, 192);
    const autoChannel = computeAutoLevelsFromHistogram(lowContrastHist, "rgb", 0.005);
    expect(autoChannel.inputBlack).toBeGreaterThanOrEqual(64);
    expect(autoChannel.inputBlack).toBeLessThan(76);
    expect(autoChannel.inputWhite).toBeLessThanOrEqual(192);
    expect(autoChannel.inputWhite).toBeGreaterThan(180);

    const autoState = applyAutoLevelsToState(initial, lowContrastHist, "rgb");
    const darkBefore = 72 / 255;
    const brightBefore = 184 / 255;
    const [darkAfter] = applyLevelsToRgb([darkBefore, darkBefore, darkBefore], autoState);
    const [brightAfter] = applyLevelsToRgb([brightBefore, brightBefore, brightBefore], autoState);
    expect(brightAfter - darkAfter).toBeGreaterThan((brightBefore - darkBefore) * 1.6);
  });

  it("シナリオ 2: 8色 HSL ミキサーで赤色帯の彩度・色相を変えたとき赤ピクセルは変化し青ピクセルは保持される", () => {
    // Master + 8 色帯の完全構成
    expect(HSL_COLOR_BANDS).toHaveLength(9);
    expect(HSL_CHROMATIC_BANDS.map((b) => b.id)).toEqual([
      "red",
      "orange",
      "yellow",
      "green",
      "aqua",
      "blue",
      "purple",
      "magenta",
    ]);

    // 任意の色相にわたって 8 色帯の重み総和が 1.0（段差のない Partition of Unity）
    for (let deg = 0; deg < 360; deg += 15) {
      const totalWeight = HSL_CHROMATIC_BANDS.reduce(
        (acc, band) => acc + computeHslBandWeight(deg, band.id),
        0,
      );
      expect(totalWeight).toBeCloseTo(1, 5);
    }

    // 純赤 (0°) は red=1・blue=0、純青 (240°) は blue=1・red=0
    expect(computeHslBandWeight(0, "red")).toBeCloseTo(1, 6);
    expect(computeHslBandWeight(0, "blue")).toBeCloseTo(0, 6);
    expect(computeHslBandWeight(240, "blue")).toBeCloseTo(1, 6);
    expect(computeHslBandWeight(240, "red")).toBeCloseTo(0, 6);

    // 赤ピクセルと青ピクセルを用意し、赤色帯のみ色相 +55°・彩度 -45・輝度 +18 に変更
    const redPixel: [number, number, number] = [0.9, 0.14, 0.14];
    const bluePixel: [number, number, number] = [0.14, 0.22, 0.92];

    const initialMixer = createDefaultHslMixerState();
    expect(isHslMixerNeutral(initialMixer)).toBe(true);

    const redEditedMixer = updateHslBand(initialMixer, "red", {
      hue: 55,
      saturation: -45,
      lightness: 18,
    });
    expect(isHslMixerNeutral(redEditedMixer)).toBe(false);

    const redAfter = applyHslMixerToRgb(redPixel, redEditedMixer);
    const blueAfter = applyHslMixerToRgb(bluePixel, redEditedMixer);

    // 赤ピクセルは色相が黄〜オレンジ寄りへシフト（G が大きく増加）し、彩度も低下する
    const [redHBefore, redSBefore, redLBefore] = rgbToHsl(...redPixel);
    const [redHAfter, redSAfter, redLAfter] = rgbToHsl(...redAfter);
    expect(redHAfter).toBeCloseTo((redHBefore + 55) % 360, 0);
    expect(redSAfter).toBeLessThan(redSBefore - 0.2);
    expect(redLAfter).toBeGreaterThan(redLBefore + 0.05);

    // 青ピクセルは赤色帯の影響を受けず厳密に保持される
    expect(blueAfter[0]).toBeCloseTo(bluePixel[0], 5);
    expect(blueAfter[1]).toBeCloseTo(bluePixel[1], 5);
    expect(blueAfter[2]).toBeCloseTo(bluePixel[2], 5);

    // 逆に青色帯の彩度を -80 に下げると青ピクセルが脱色され、赤ピクセルは保持される
    const blueMutedMixer = updateHslBand(initialMixer, "blue", { saturation: -80 });
    const redUnderBlueEdit = applyHslMixerToRgb(redPixel, blueMutedMixer);
    const blueUnderBlueEdit = applyHslMixerToRgb(bluePixel, blueMutedMixer);
    expect(redUnderBlueEdit[0]).toBeCloseTo(redPixel[0], 5);
    expect(redUnderBlueEdit[1]).toBeCloseTo(redPixel[1], 5);
    expect(redUnderBlueEdit[2]).toBeCloseTo(redPixel[2], 5);
    expect(rgbToHsl(...blueUnderBlueEdit)[1]).toBeLessThan(rgbToHsl(...bluePixel)[1] * 0.35);

    // Master 彩度 -100 で全色が無彩色化（R=G=B）される
    const monoMixer = updateHslBand(initialMixer, "master", { saturation: -100 });
    const monoRed = applyHslMixerToRgb(redPixel, monoMixer);
    expect(monoRed[0]).toBeCloseTo(monoRed[1], 5);
    expect(monoRed[1]).toBeCloseTo(monoRed[2], 5);

    // 色帯別リセットは対象帯だけ戻し他帯を維持する
    const multiBand = updateHslBand(redEditedMixer, "blue", { hue: -30 });
    const afterRedReset = resetHslBand(multiBand, "red");
    expect(afterRedReset.red).toEqual({ hue: 0, saturation: 0, lightness: 0 });
    expect(afterRedReset.blue.hue).toBe(-30);

    // RGB <-> HSL 往復変換の正確性確認
    const roundTripped = hslToRgb(...rgbToHsl(0.76, 0.34, 0.58));
    expect(roundTripped[0]).toBeCloseTo(0.76, 5);
    expect(roundTripped[1]).toBeCloseTo(0.34, 5);
    expect(roundTripped[2]).toBeCloseTo(0.58, 5);
  });

  it("シナリオ 3: 16+ 種ブレンドモードのグループ定義・PSD 4文字キー・Canvas/CSS マッピング・数学的正確性", () => {
    // 6 グループ・全 17 モード（Normal + 16 合成モード）
    expect(BLEND_MODE_GROUPS.map((g) => g.id)).toEqual([
      "normal",
      "darken",
      "lighten",
      "contrast",
      "comparative",
      "component",
    ]);
    expect(BLEND_MODE_CATALOG).toHaveLength(17);

    // 全 PSD キーが厳密に 4 文字で一意、逆引き可能
    const psdKeys = new Set<string>();
    for (const def of BLEND_MODE_CATALOG) {
      expect(def.psdKey).toHaveLength(4);
      expect(psdKeys.has(def.psdKey)).toBe(false);
      psdKeys.add(def.psdKey);
      expect(getBlendModeByPsdKey(def.psdKey)?.id).toBe(def.id);
      expect(resolveBlendMode(def.psdKey).id).toBe(def.id);
    }

    // エイリアス & Canvas/CSS マッピング確認
    expect(resolveBlendMode("linear_dodge").id).toBe("add");
    expect(resolveBlendMode("lddg").id).toBe("add");
    expect(mapBlendModeToCanvasOperation("normal")).toBe("source-over");
    expect(mapBlendModeToCanvasOperation("add")).toBe("lighter");
    expect(mapBlendModeToCanvasOperation("soft_light")).toBe("soft-light");
    expect(mapBlendModeToCssMixBlendMode("color_dodge")).toBe("color-dodge");
    expect(mapBlendModeToCssMixBlendMode("add")).toBe("plus-lighter");

    // 数学的正確性検証（代表ピクセル base / top）
    const base: [number, number, number] = [0.4, 0.6, 0.8];
    const top: [number, number, number] = [0.8, 0.3, 0.5];

    // opacity = 0 は全モードで常に base と一致、opacity = 0.5 は線形補間中点
    for (const def of BLEND_MODE_CATALOG) {
      const zeroAlpha = blendRgb(def.id, base, top, 0);
      expect(zeroAlpha[0]).toBeCloseTo(base[0], 6);
      expect(zeroAlpha[1]).toBeCloseTo(base[1], 6);
      expect(zeroAlpha[2]).toBeCloseTo(base[2], 6);

      const full = blendRgb(def.id, base, top, 1);
      const half = blendRgb(def.id, base, top, 0.5);
      expect(half[0]).toBeCloseTo((base[0] + full[0]) / 2, 5);
      expect(half[1]).toBeCloseTo((base[1] + full[1]) / 2, 5);
      expect(half[2]).toBeCloseTo((base[2] + full[2]) / 2, 5);
    }

    // Separable modes 厳密値チェック
    const checkSeparable = (mode: ProBlendModeId, expected: [number, number, number]) => {
      const out = blendRgb(mode, base, top, 1);
      expect(out[0]).toBeCloseTo(expected[0], 4);
      expect(out[1]).toBeCloseTo(expected[1], 4);
      expect(out[2]).toBeCloseTo(expected[2], 4);
    };

    checkSeparable("normal", [0.8, 0.3, 0.5]);
    checkSeparable("darken", [0.4, 0.3, 0.5]);
    checkSeparable("multiply", [0.32, 0.18, 0.4]);
    checkSeparable("color_burn", [1 - (1 - 0.4) / 0.8, 0, 1 - (1 - 0.8) / 0.5]);
    checkSeparable("lighten", [0.8, 0.6, 0.8]);
    checkSeparable("screen", [1 - 0.6 * 0.2, 1 - 0.4 * 0.7, 1 - 0.2 * 0.5]);
    checkSeparable("color_dodge", [1, Math.min(1, 0.6 / 0.7), 1]);
    checkSeparable("add", [1, 0.9, 1]);
    checkSeparable("overlay", [
      2 * 0.4 * 0.8,
      1 - 2 * (1 - 0.6) * (1 - 0.3),
      1 - 2 * (1 - 0.8) * (1 - 0.5),
    ]);
    checkSeparable("hard_light", [1 - 2 * (1 - 0.4) * (1 - 0.8), 2 * 0.6 * 0.3, 2 * 0.8 * 0.5]);
    checkSeparable("soft_light", [
      0.4 + (2 * 0.8 - 1) * (Math.sqrt(0.4) - 0.4),
      0.6 - (1 - 2 * 0.3) * 0.6 * 0.4,
      0.8,
    ]);
    checkSeparable("difference", [0.4, 0.3, 0.3]);
    checkSeparable("exclusion", [
      0.4 + 0.8 - 2 * 0.4 * 0.8,
      0.6 + 0.3 - 2 * 0.6 * 0.3,
      0.8 + 0.5 - 2 * 0.8 * 0.5,
    ]);

    // Non-separable component modes（W3C 輝度・彩度不変条件）
    const baseRich: [number, number, number] = [0.25, 0.55, 0.75];
    const topRich: [number, number, number] = [0.85, 0.35, 0.2];

    const hueOut = blendRgb("hue", baseRich, topRich, 1);
    expect(rec601Luminance(hueOut)).toBeCloseTo(rec601Luminance(baseRich), 3);
    expect(hueOut[0]).toBeGreaterThan(hueOut[2]); // top の暖色相が移る

    const satOut = blendRgb("saturation", baseRich, topRich, 1);
    expect(rec601Luminance(satOut)).toBeCloseTo(rec601Luminance(baseRich), 3);
    expect(w3cSaturation(satOut)).toBeGreaterThan(w3cSaturation(baseRich)); // top の高彩度が移る

    const colorOut = blendRgb("color", baseRich, topRich, 1);
    expect(rec601Luminance(colorOut)).toBeCloseTo(rec601Luminance(baseRich), 3);
    expect(colorOut[0]).toBeGreaterThan(colorOut[2]); // top の色相・彩度が移る

    const lumOut = blendRgb("luminosity", baseRich, topRich, 1);
    expect(rec601Luminance(lumOut)).toBeCloseTo(rec601Luminance(topRich), 3);
    expect(lumOut[2]).toBeGreaterThan(lumOut[0]); // base の青系色相が保たれる
  });

  it("シナリオ 4: PhotoLevelsHslPanel の SSR 描画（レベル補正 SVG ヒストグラム・スライダー・8色 HSL ピル）", () => {
    const histogram = createHistogramFromRange(48, 210);
    const customLevels = {
      ...createDefaultLevelsState(),
      rgb: {
        inputBlack: 24,
        gamma: 1.25,
        inputWhite: 232,
        outputBlack: 10,
        outputWhite: 245,
      },
    };
    const customHsl = updateHslBand(createDefaultHslMixerState(), "red", {
      hue: 18,
      saturation: 35,
      lightness: -12,
    });

    const html = renderToStaticMarkup(
      createElement(PhotoLevelsHslPanel, {
        levels: customLevels,
        hsl: customHsl,
        histogram,
        initialLevelsChannel: "rgb",
        initialHslBand: "red",
      }),
    );

    // パネル骨格・レベル補正セクション
    expect(html).toContain('data-testid="photo-levels-hsl-panel"');
    expect(html).toContain('data-testid="photo-levels-section"');
    expect(html).toContain("レベル補正");
    expect(html).toContain("自動レベル補正");
    expect(html).toContain('data-testid="levels-histogram-svg"');
    expect(html).toContain('data-testid="levels-histogram-path"');
    expect(html).toContain('data-levels-handle="input-black"');
    expect(html).toContain('data-levels-handle="gamma"');
    expect(html).toContain('data-levels-handle="input-white"');
    expect(html).toContain('data-levels-handle="output-black"');
    expect(html).toContain('data-levels-handle="output-white"');
    for (const ch of LEVELS_CHANNELS) {
      expect(html).toContain(`data-levels-channel="${ch.id}"`);
    }
    expect(html).toContain("10 〜 245");

    // 8色 HSL ミキサーセクション
    expect(html).toContain('data-testid="photo-hsl-mixer-section"');
    expect(html).toContain("HSL / 特定色域ミキサー");
    for (const band of HSL_COLOR_BANDS) {
      expect(html).toContain(`data-hsl-band="${band.id}"`);
    }
    expect(html).toContain('data-hsl-modified="red"');
    expect(html).toContain("色相 (Hue)");
    expect(html).toContain("彩度 (Saturation)");
    expect(html).toContain("輝度 (Lightness)");
    expect(html).toContain("色帯リセット");
    expect(html).toContain("全リセット");
    expect(html).toContain('data-testid="hsl-preview-before"');
    expect(html).toContain('data-testid="hsl-preview-after"');
  });
});
