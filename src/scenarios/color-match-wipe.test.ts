import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  applyAutoWbToConfig,
  applyFullColorMatchPipeline,
  ColorMatchWipePanel,
  createDefaultColorMatchWipeConfig,
  getBuiltinReferenceShots,
  registerReferenceShotInConfig,
  updateWipeSettingsInConfig,
} from "../features/color/ColorMatchWipePanel";
import {
  analyzeShotColorStats,
  applyShotColorMatchToRgbaBuffer,
  applyWhiteBalanceToRgbaBuffer,
  compositeSplitScreenWipe,
  formatSignedColorDelta,
  solveAutoWhiteBalanceGrayWorld,
  solveWhiteBalanceFromWhitePoint,
} from "../features/color/colorMatchEngine";

function measureChannelMeans(rgba: Uint8ClampedArray): { r: number; g: number; b: number } {
  const count = Math.floor(rgba.length / 4);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let i = 0; i < count; i += 1) {
    const o = i * 4;
    sumR += rgba[o];
    sumG += rgba[o + 1];
    sumB += rgba[o + 2];
  }
  return { r: sumR / count, g: sumG / count, b: sumB / count };
}

/** Builds a synthetic textured RGBA frame with realistic tonal variation and a strong cast. */
function buildCastImage(
  width: number,
  height: number,
  channelScale: readonly [number, number, number],
  addSpecularAndShadowOutliers = false,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      // Neutral gray scene (values roughly 90..175) illuminated by tinted light
      const base = 95 + ((x * 7 + y * 11) % 75);
      data[idx] = Math.min(255, Math.max(0, Math.round(base * channelScale[0])));
      data[idx + 1] = Math.min(255, Math.max(0, Math.round(base * channelScale[1])));
      data[idx + 2] = Math.min(255, Math.max(0, Math.round(base * channelScale[2])));
      data[idx + 3] = x === 0 && y === 0 ? 180 : 255;
    }
  }

  if (addSpecularAndShadowOutliers && width * height >= 40) {
    // Inject clipped specular highlight and near-black shadow noise pixels
    data[4] = 255;
    data[5] = 255;
    data[6] = 255;
    data[7] = 255;
    data[8] = 4;
    data[9] = 3;
    data[10] = 2;
    data[11] = 255;
  }

  return data;
}

describe("Issue #184: 自動ホワイトバランス・基準カット色合わせ・分割比較ワイプ 利用者シナリオ", () => {
  it("シナリオ 1: 強い暖色（オレンジ）かぶり画像へ全体解析・白点指定の自動ホワイトバランスを適用すると色温度・色かぶりが中立方向へ補正され |R - B| が劇的に減少する", () => {
    const warmRgba = buildCastImage(24, 16, [1.32, 0.96, 0.56], true);
    const originalSnapshot = new Uint8ClampedArray(warmRgba);
    const beforeMeans = measureChannelMeans(warmRgba);
    const beforeCast = Math.abs(beforeMeans.r - beforeMeans.b);
    expect(beforeCast).toBeGreaterThan(80);

    // 1. 全体解析（Gray-World）による自動ホワイトバランス算出
    const grayWorldSolution = solveAutoWhiteBalanceGrayWorld(warmRgba);
    expect(grayWorldSolution.rGain).toBeLessThan(grayWorldSolution.bGain);
    expect(grayWorldSolution.temperatureDelta).toBeLessThan(0);
    expect(grayWorldSolution.temperatureDelta).toBeGreaterThanOrEqual(-100);
    expect(grayWorldSolution.tintDelta).toBeGreaterThanOrEqual(-100);
    expect(grayWorldSolution.tintDelta).toBeLessThanOrEqual(100);

    const wb0 = applyWhiteBalanceToRgbaBuffer(warmRgba, grayWorldSolution, 0);
    const wb50 = applyWhiteBalanceToRgbaBuffer(warmRgba, grayWorldSolution, 0.5);
    const wb100 = applyWhiteBalanceToRgbaBuffer(warmRgba, grayWorldSolution, 1);

    // 元バッファは非破壊で維持され、強度 0% は元画素と完全一致、アルファ値も保持される
    expect(warmRgba).toEqual(originalSnapshot);
    expect(Array.from(wb0)).toEqual(Array.from(originalSnapshot));
    expect(wb100[3]).toBe(180);

    const cast50 = Math.abs(measureChannelMeans(wb50).r - measureChannelMeans(wb50).b);
    const cast100 = Math.abs(measureChannelMeans(wb100).r - measureChannelMeans(wb100).b);

    // 強度に応じて中立化が段階的に進み、100% で |R - B| が劇的に低下する
    expect(cast100).toBeLessThan(beforeCast * 0.15);
    expect(cast50).toBeLessThan(beforeCast);
    expect(cast50).toBeGreaterThan(cast100);

    // 2. 白基準点（White-Point Pick）による厳密中立化
    const sampledWhiteCard = [
      Math.round(160 * 1.32),
      Math.round(160 * 0.96),
      Math.round(160 * 0.56),
    ] as const;
    const wpSolution = solveWhiteBalanceFromWhitePoint(
      sampledWhiteCard[0],
      sampledWhiteCard[1],
      sampledWhiteCard[2],
    );
    expect(wpSolution.rGain).toBeLessThan(wpSolution.bGain);
    expect(wpSolution.temperatureDelta).toBeLessThan(0);

    // サンプルした白点そのものが無彩色（R ≈ G ≈ B）へ中和される
    const singleWhitePixel = new Uint8ClampedArray([
      sampledWhiteCard[0],
      sampledWhiteCard[1],
      sampledWhiteCard[2],
      255,
    ]);
    const neutralizedWhite = applyWhiteBalanceToRgbaBuffer(singleWhitePixel, wpSolution, 1);
    expect(Math.abs(neutralizedWhite[0] - neutralizedWhite[1])).toBeLessThanOrEqual(2);
    expect(Math.abs(neutralizedWhite[0] - neutralizedWhite[2])).toBeLessThanOrEqual(2);

    // 画像全体へ白点補正を適用しても |R - B| が劇的に低下する
    const wpCorrectedImage = applyWhiteBalanceToRgbaBuffer(warmRgba, wpSolution, 1);
    const wpCast = Math.abs(
      measureChannelMeans(wpCorrectedImage).r - measureChannelMeans(wpCorrectedImage).b,
    );
    expect(wpCast).toBeLessThan(beforeCast * 0.15);

    // 3. 緑かぶり（蛍光灯）を白点指定するとマゼンタ側（正の tintDelta）が算出される
    const greenCastSolution = solveWhiteBalanceFromWhitePoint(165, 215, 165);
    expect(greenCastSolution.tintDelta).toBeGreaterThan(0);
    expect(greenCastSolution.gGain).toBeLessThan(greenCastSolution.rGain);
  });

  it("シナリオ 2: 基準カット（リファレンス）を登録して Reinhard CIE Lab ショットカラーマッチを適用すると、強度 0%・50%・100% に比例してターゲットの Lab 平均・標準偏差が基準カットへ近づく", () => {
    // 基準カット: 明るくコントラストがあり暖色傾向のカット
    const referenceRgba = new Uint8ClampedArray(20 * 16 * 4);
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 20; x += 1) {
        const o = (y * 20 + x) * 4;
        const ramp = (x / 19) * 90 + (y / 15) * 40;
        referenceRgba[o] = Math.min(255, Math.round(115 + ramp));
        referenceRgba[o + 1] = Math.min(255, Math.round(92 + ramp * 0.85));
        referenceRgba[o + 2] = Math.min(255, Math.round(62 + ramp * 0.65));
        referenceRgba[o + 3] = 255;
      }
    }

    // ターゲットカット: 暗めで低コントラスト・寒色（青寄り）のカット
    const targetRgba = new Uint8ClampedArray(20 * 16 * 4);
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 20; x += 1) {
        const o = (y * 20 + x) * 4;
        const ramp = (x / 19) * 36 + (y / 15) * 18;
        targetRgba[o] = Math.round(52 + ramp * 0.7);
        targetRgba[o + 1] = Math.round(74 + ramp * 0.85);
        targetRgba[o + 2] = Math.round(112 + ramp);
        targetRgba[o + 3] = x === 3 && y === 2 ? 200 : 255;
      }
    }
    const targetSnapshot = new Uint8ClampedArray(targetRgba);

    const refStats = analyzeShotColorStats(referenceRgba);
    const targetStats = analyzeShotColorStats(targetRgba);

    // 基準は明るく暖色（高 L*, 正の b*）、ターゲットは暗く寒色（低 L*, 負の b*）
    expect(refStats.meanL).toBeGreaterThan(targetStats.meanL + 15);
    expect(refStats.meanB).toBeGreaterThan(10);
    expect(targetStats.meanB).toBeLessThan(-10);
    expect(refStats.stdL).toBeGreaterThan(targetStats.stdL);

    const matched0 = applyShotColorMatchToRgbaBuffer(targetRgba, refStats, 0);
    const matched50 = applyShotColorMatchToRgbaBuffer(targetRgba, refStats, 0.5);
    const matched100 = applyShotColorMatchToRgbaBuffer(targetRgba, refStats, 1);

    // 0% は元画素と 1 バイトも違わず完全一致し、元バッファは破壊されない
    expect(targetRgba).toEqual(targetSnapshot);
    expect(Array.from(matched0)).toEqual(Array.from(targetSnapshot));
    // アルファチャネルはそのまま保持される
    expect(matched100[(2 * 20 + 3) * 4 + 3]).toBe(200);

    const stats50 = analyzeShotColorStats(matched50);
    const stats100 = analyzeShotColorStats(matched100);

    const distL0 = Math.abs(targetStats.meanL - refStats.meanL);
    const distL50 = Math.abs(stats50.meanL - refStats.meanL);
    const distL100 = Math.abs(stats100.meanL - refStats.meanL);

    const distB0 = Math.abs(targetStats.meanB - refStats.meanB);
    const distB50 = Math.abs(stats50.meanB - refStats.meanB);
    const distB100 = Math.abs(stats100.meanB - refStats.meanB);

    const distStdL0 = Math.abs(targetStats.stdL - refStats.stdL);
    const distStdL50 = Math.abs(stats50.stdL - refStats.stdL);
    const distStdL100 = Math.abs(stats100.stdL - refStats.stdL);

    // 0% -> 50% -> 100% にかけて単調かつ比例的に基準カットの Lab 統計へ収束する
    expect(distL100).toBeLessThan(3);
    expect(distL50).toBeLessThan(distL0);
    expect(distL50).toBeGreaterThan(distL100);

    expect(distB100).toBeLessThan(5);
    expect(distB50).toBeLessThan(distB0);
    expect(distB50).toBeGreaterThan(distB100);

    expect(distStdL100).toBeLessThan(distStdL0 * 0.25);
    expect(distStdL50).toBeLessThan(distStdL0);
    expect(distStdL50).toBeGreaterThan(distStdL100);
  });

  it("シナリオ 3: 分割比較ワイプが左右・上下の境界位置どおりに補正前／基準カットと補正後を合成し、カラーマッチ＆分割比較パネルの一連の操作と表示が成立する", () => {
    const width = 10;
    const height = 8;
    const beforeRgba = new Uint8ClampedArray(width * height * 4);
    const afterRgba = new Uint8ClampedArray(width * height * 4);

    for (let i = 0; i < width * height; i += 1) {
      const o = i * 4;
      // Before/Reference: Red marker (220, 40, 30, 255)
      beforeRgba[o] = 220;
      beforeRgba[o + 1] = 40;
      beforeRgba[o + 2] = 30;
      beforeRgba[o + 3] = 255;
      // After: Teal marker (20, 190, 210, 255)
      afterRgba[o] = 20;
      afterRgba[o + 1] = 190;
      afterRgba[o + 2] = 210;
      afterRgba[o + 3] = 255;
    }

    // 1. 左右分割（vertical）40%: x = 0..3 は Before, x = 4..9 は After
    const vert40 = compositeSplitScreenWipe(beforeRgba, afterRgba, width, height, 40, "vertical");
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const o = (y * width + x) * 4;
        if (x < 4) {
          expect([vert40[o], vert40[o + 1], vert40[o + 2]]).toEqual([220, 40, 30]);
        } else {
          expect([vert40[o], vert40[o + 1], vert40[o + 2]]).toEqual([20, 190, 210]);
        }
      }
    }

    // 2. 上下分割（horizontal）25%: y = 0..1 は Before/Reference, y = 2..7 は After
    const horiz25 = compositeSplitScreenWipe(
      beforeRgba,
      afterRgba,
      width,
      height,
      25,
      "horizontal",
    );
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const o = (y * width + x) * 4;
        if (y < 2) {
          expect([horiz25[o], horiz25[o + 1], horiz25[o + 2]]).toEqual([220, 40, 30]);
        } else {
          expect([horiz25[o], horiz25[o + 1], horiz25[o + 2]]).toEqual([20, 190, 210]);
        }
      }
    }

    // 端値 0%（全面 After）と 100%（全面 Before）
    const at0 = compositeSplitScreenWipe(beforeRgba, afterRgba, width, height, 0, "vertical");
    expect(Array.from(at0)).toEqual(Array.from(afterRgba));
    const at100 = compositeSplitScreenWipe(beforeRgba, afterRgba, width, height, 100, "horizontal");
    expect(Array.from(at100)).toEqual(Array.from(beforeRgba));

    // 3. ColorMatchWipePanel の実ワークフロー状態遷移と UI 表示検証
    const warmSource = buildCastImage(16, 12, [1.28, 0.96, 0.62]);
    let config = createDefaultColorMatchWipeConfig();

    // 自動ホワイトバランス（全体解析）実行
    const wbTransition = applyAutoWbToConfig(config, warmSource, "gray-world");
    config = wbTransition.nextConfig;
    expect(config.whiteBalanceMode).toBe("gray-world");
    expect(config.whiteBalance.temperatureDelta).toBeLessThan(0);

    // 内蔵基準カットを登録し、基準カット比較・上下分割・ワイプ位置 65% へ切替
    const presets = getBuiltinReferenceShots();
    expect(presets.length).toBeGreaterThanOrEqual(4);
    config = registerReferenceShotInConfig(config, presets[1]);
    config = updateWipeSettingsInConfig(config, {
      wipeCompareMode: "reference-current",
      wipeOrientation: "horizontal",
      wipePositionPct: 65,
    });

    // パイプライン適用で元画像から実際に色変換が行われる
    const graded = applyFullColorMatchPipeline(warmSource, config);
    expect(Array.from(graded)).not.toEqual(Array.from(warmSource));

    // パネルの UI レンダリング検証（日本語プロ向け UI 要素・数値表示・ワイプ分割線）
    const html = renderToStaticMarkup(
      createElement(ColorMatchWipePanel, {
        config,
        onChange: () => {},
        sourceImage: { width: 16, height: 12, data: warmSource },
      }),
    );

    expect(html).toContain('data-testid="color-match-wipe-panel"');
    expect(html).toContain("自動ホワイトバランス（全体解析）");
    expect(html).toContain(
      `色温度 ${formatSignedColorDelta(config.whiteBalance.temperatureDelta)} / 色かぶり ${formatSignedColorDelta(config.whiteBalance.tintDelta)}`,
    );
    expect(html).toContain("左右分割");
    expect(html).toContain("上下分割");
    expect(html).toContain("補正前後");
    expect(html).toContain("基準カット比較");
    expect(html).toContain('data-testid="wipe-divider-overlay"');
    expect(html).toContain('data-orientation="horizontal"');
    expect(html).toContain("top:65%");
    expect(html).toContain("基準カット");
    expect(html).toContain("CIE Lab 解析済");
    expect(html).toContain(presets[1].label);
  });
});
