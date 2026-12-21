import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MagicWandRefinePanel } from "../features/photo/MagicWandRefinePanel";
import {
  applyMagicWandPreset,
  applyRefinedMaskToRgbaBuffer,
  computeMagicWandMask,
  computeMaskCoverageStats,
  createDefaultMagicWandConfig,
  MAGIC_WAND_PRESETS,
  type MagicWandConfig,
  refineSelectionMask,
  resetMagicWandConfig,
} from "../features/photo/magicWandRefineEngine";

/**
 * Creates a 64x64 studio product photo:
 * - Outer white background (255, 255, 255, 255)
 * - Solid red ring in x in [12..51], y in [12..51] with thickness 10px (220, 36, 36, 255)
 * - Isolated inner white region trapped inside the ring: x in [22..41], y in [22..41]
 */
function createWhiteBgWithRedRingImage(width = 64, height = 64): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const inOuterRect = x >= 12 && x <= 51 && y >= 12 && y <= 51;
      const inInnerHole = x >= 22 && x <= 41 && y >= 22 && y <= 41;
      const isRing = inOuterRect && !inInnerHole;

      if (isRing) {
        rgba[idx] = 220;
        rgba[idx + 1] = 36;
        rgba[idx + 2] = 36;
      } else {
        rgba[idx] = 255;
        rgba[idx + 1] = 255;
        rgba[idx + 2] = 255;
      }
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function readMask(mask: Uint8ClampedArray, width: number, x: number, y: number): number {
  return mask[y * width + x];
}

function readPixel(
  rgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const idx = (y * width + x) * 4;
  return [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]];
}

describe("Issue #212: Photo 自動選択 (マジックワンド / 色域選択)・境界調整エンジン & スタジオパネル 利用者シナリオ", () => {
  it("シナリオ 1: 隣接モード (contiguous: true) では外側白背景のみを選択して赤い輪の内側に閉じ込められた白領域を一切選ばず、contiguous: false (色域選択) に切り替えると内外両方の白領域と境界の滑らかなアンチエイリアス減衰が選択される", () => {
    const width = 64;
    const height = 64;
    const image = createWhiteBgWithRedRingImage(width, height);

    // 1. 隣接マジックワンド (seed = 左上の外側白背景)
    const contiguousConfig: MagicWandConfig = {
      ...createDefaultMagicWandConfig(),
      enabled: true,
      seedX: 0.03,
      seedY: 0.03,
      sampleMode: "seed_pixel",
      tolerance: 24,
      contiguous: true,
    };
    const contiguousMask = computeMagicWandMask(image, width, height, contiguousConfig);

    // 外側の白背景は四隅とも 255 で選択される
    expect(readMask(contiguousMask, width, 2, 2)).toBe(255);
    expect(readMask(contiguousMask, width, 61, 2)).toBe(255);
    expect(readMask(contiguousMask, width, 2, 61)).toBe(255);
    expect(readMask(contiguousMask, width, 61, 61)).toBe(255);
    expect(readMask(contiguousMask, width, 11, 32)).toBe(255);

    // 赤い輪自体は未選択 (0)
    expect(readMask(contiguousMask, width, 15, 32)).toBe(0);
    expect(readMask(contiguousMask, width, 48, 32)).toBe(0);

    // 赤い輪に囲まれて孤立した中央の白い領域は 1 ピクセルも選択されない
    for (let y = 22; y <= 41; y += 1) {
      for (let x = 22; x <= 41; x += 1) {
        expect(readMask(contiguousMask, width, x, y)).toBe(0);
      }
    }

    // 2. 非隣接モード (contiguous: false) へ切り替えると外側・内側の両方の白領域が選ばれる
    const nonContiguousConfig: MagicWandConfig = {
      ...contiguousConfig,
      contiguous: false,
      sampleMode: "color_range",
      targetColorHex: "#FFFFFF",
      tolerance: 24,
    };
    const colorRangeMask = computeMagicWandMask(image, width, height, nonContiguousConfig);

    expect(readMask(colorRangeMask, width, 2, 2)).toBe(255);
    expect(readMask(colorRangeMask, width, 32, 32)).toBe(255);
    expect(readMask(colorRangeMask, width, 24, 24)).toBe(255);
    expect(readMask(colorRangeMask, width, 15, 32)).toBe(0);

    const contiguousStats = computeMaskCoverageStats(contiguousMask);
    const colorRangeStats = computeMaskCoverageStats(colorRangeMask);
    // 20x20 = 400 ピクセル分だけ非隣接の選択面積が大きい
    expect(colorRangeStats.selectedPixels - contiguousStats.selectedPixels).toBe(400);

    // 3. 色域選択では許容値境界付近の中間色が滑らかなアンチエイリアス中間値 (1..254) を生成する
    const gradientW = 32;
    const gradientH = 4;
    const gradientRgba = new Uint8ClampedArray(gradientW * gradientH * 4);
    for (let y = 0; y < gradientH; y += 1) {
      for (let x = 0; x < gradientW; x += 1) {
        const idx = (y * gradientW + x) * 4;
        const v = Math.max(0, 255 - x * 4);
        gradientRgba[idx] = v;
        gradientRgba[idx + 1] = v;
        gradientRgba[idx + 2] = v;
        gradientRgba[idx + 3] = 255;
      }
    }
    const gradientMask = computeMagicWandMask(gradientRgba, gradientW, gradientH, {
      ...nonContiguousConfig,
      tolerance: 40,
    });
    const softEdgePixels = Array.from(gradientMask).filter((a) => a > 0 && a < 255);
    expect(softEdgePixels.length).toBeGreaterThan(0);
    expect(readMask(gradientMask, gradientW, 0, 0)).toBe(255);
    expect(readMask(gradientMask, gradientW, gradientW - 1, 0)).toBe(0);
  });

  it("シナリオ 2: 境界調整 (収縮 -2px / 拡張 +2px / フェザー 3px / エッジコントラスト / マスク反転) が白フチ除去・滑らかな半透明グラデーション・反転を正確に実行する", () => {
    const width = 48;
    const height = 48;
    // 中央 24x24 (x=12..35, y=12..35) が選択された被写体マスクを作成
    const baseMask = new Uint8ClampedArray(width * height);
    for (let y = 12; y <= 35; y += 1) {
      for (let x = 12; x <= 35; x += 1) {
        baseMask[y * width + x] = 255;
      }
    }

    // 1. 収縮 (expandContractPx = -2): 外縁 2px (白フチ相当: x=12,13 と x=34,35) が削られて内側 20x20 (14..33) だけ残る
    const eroded = refineSelectionMask(baseMask, width, height, {
      expandContractPx: -2,
      featherPx: 0,
      edgeContrastPct: 0,
      invertMask: false,
    });
    expect(readMask(eroded, width, 12, 24)).toBe(0);
    expect(readMask(eroded, width, 13, 24)).toBe(0);
    expect(readMask(eroded, width, 14, 24)).toBe(255);
    expect(readMask(eroded, width, 33, 24)).toBe(255);
    expect(readMask(eroded, width, 34, 24)).toBe(0);
    expect(readMask(eroded, width, 35, 24)).toBe(0);
    expect(computeMaskCoverageStats(eroded).selectedPixels).toBe(20 * 20);

    // 2. 拡張 (expandContractPx = +2): 外側 2px (x=10..37, y=10..37) へ広がり 28x28 になる
    const dilated = refineSelectionMask(baseMask, width, height, {
      expandContractPx: 2,
      featherPx: 0,
      edgeContrastPct: 0,
      invertMask: false,
    });
    expect(readMask(dilated, width, 9, 24)).toBe(0);
    expect(readMask(dilated, width, 10, 24)).toBe(255);
    expect(readMask(dilated, width, 37, 24)).toBe(255);
    expect(readMask(dilated, width, 38, 24)).toBe(0);
    expect(computeMaskCoverageStats(dilated).selectedPixels).toBe(28 * 28);

    // 3. フェザー (featherPx = 3): 境界沿いに滑らかな中間アルファ値 (1..254) が生成され、中心部は 255・遠方は 0 を保つ
    const feathered = refineSelectionMask(baseMask, width, height, {
      expandContractPx: 0,
      featherPx: 3,
      edgeContrastPct: 0,
      invertMask: false,
    });
    const featherStats = computeMaskCoverageStats(feathered);
    expect(featherStats.partialPixels).toBeGreaterThan(100);
    expect(readMask(feathered, width, 24, 24)).toBe(255);
    expect(readMask(feathered, width, 2, 2)).toBe(0);

    // 境界直上は 0 < alpha < 255 で外側から内側へ単調増加する
    const edgeOut = readMask(feathered, width, 10, 24);
    const edgeBorder = readMask(feathered, width, 12, 24);
    const edgeIn = readMask(feathered, width, 14, 24);
    expect(edgeOut).toBeGreaterThan(0);
    expect(edgeOut).toBeLessThan(edgeBorder);
    expect(edgeBorder).toBeLessThan(edgeIn);
    expect(edgeIn).toBeLessThan(255);

    // 4. エッジコントラスト (edgeContrastPct = 80): フェザーの曖昧領域を中央 (128) から 0 / 255 側へ引き締める
    const contrasted = refineSelectionMask(baseMask, width, height, {
      expandContractPx: 0,
      featherPx: 3,
      edgeContrastPct: 80,
      invertMask: false,
    });
    expect(readMask(contrasted, width, 10, 24)).toBeLessThan(edgeOut);
    expect(readMask(contrasted, width, 14, 24)).toBeGreaterThan(edgeIn);

    // 5. マスク反転 (invertMask = true): すべての画素が 255 - m へ正確に反転する
    const inverted = refineSelectionMask(baseMask, width, height, {
      expandContractPx: 0,
      featherPx: 3,
      edgeContrastPct: 0,
      invertMask: true,
    });
    for (let i = 0; i < feathered.length; i += 1) {
      expect(inverted[i]).toBe(255 - feathered[i]);
    }
  });

  it("シナリオ 3: 非破壊背景透過・被写体残し・無効化/リセットによる1バイト完全復元と MagicWandRefinePanel の一連のスタジオ編集フロー", () => {
    const width = 64;
    const height = 64;
    const originalRgba = createWhiteBgWithRedRingImage(width, height);
    const immutableSnapshot = new Uint8ClampedArray(originalRgba);
    const noop = () => {};

    // 1. 初期状態（無効・バイパス）のパネル描画と完全非破壊パススルー
    let cfg = createDefaultMagicWandConfig();
    expect(cfg.enabled).toBe(false);

    const disabledOut = applyRefinedMaskToRgbaBuffer(originalRgba, width, height, cfg);
    expect(disabledOut).toEqual(originalRgba);
    expect(disabledOut).not.toBe(originalRgba);

    const initialMarkup = renderToStaticMarkup(
      createElement(MagicWandRefinePanel, {
        config: cfg,
        sampleRgba: originalRgba,
        sampleWidth: width,
        sampleHeight: height,
        onChange: noop,
      }),
    );
    expect(initialMarkup).toContain('data-testid="magic-wand-refine-panel"');
    expect(initialMarkup).toContain('data-testid="magic-wand-master-toggle"');
    expect(initialMarkup).toContain('data-testid="magic-wand-bypass-banner"');
    expect(initialMarkup).toContain('data-testid="magic-wand-preview-stage"');
    expect(initialMarkup).toContain('data-testid="magic-wand-coverage-readout"');
    expect(initialMarkup).toContain('data-testid="magic-wand-contiguous-checkbox"');
    expect(initialMarkup).toContain('data-testid="magic-wand-invert-toggle"');
    expect(initialMarkup).toContain('data-testid="magic-wand-reset-button"');
    expect(initialMarkup).toContain("クリック隣接選択 (マジックワンド)");
    expect(initialMarkup).toContain("画面全体の近似色 (色域選択)");
    expect(initialMarkup).toContain("選んだ背景を消す");
    expect(initialMarkup).toContain("選んだ被写体を残す");

    // 全 4 クイックプリセットが描画されている
    for (const preset of MAGIC_WAND_PRESETS) {
      expect(initialMarkup).toContain(`data-testid="magic-wand-preset-${preset.id}"`);
      expect(initialMarkup).toContain(preset.label);
    }

    // 2. 「白背景ワンクリック透過」プリセットを適用し、さらにフェザー 3px で非破壊背景透過
    cfg = applyMagicWandPreset("white_bg_cutout", cfg);
    cfg = { ...cfg, featherPx: 3 };
    const bgRemoved = applyRefinedMaskToRgbaBuffer(originalRgba, width, height, cfg);

    // 元 RGBA バッファは 1 バイトも書き換えられていない
    expect(originalRgba).toEqual(immutableSnapshot);
    // 外側白背景は完全に透明 (alpha = 0)
    expect(readPixel(bgRemoved, width, 2, 2)[3]).toBe(0);
    // 赤い輪の内部は不透明 (alpha = 255) かつ RGB をそのまま保持
    expect(readPixel(bgRemoved, width, 17, 32)).toEqual([220, 36, 36, 255]);
    // 赤い輪に閉じ込められた内側の白穴は隣接モードのため不透明のまま残る
    expect(readPixel(bgRemoved, width, 32, 32)).toEqual([255, 255, 255, 255]);
    // 境界付近にフェザーによる滑らかな半透明アルファ (1..254) が生まれる
    const ringEdgeAlpha = readPixel(bgRemoved, width, 12, 32)[3];
    expect(ringEdgeAlpha).toBeGreaterThan(0);
    expect(ringEdgeAlpha).toBeLessThan(255);

    const activeMarkup = renderToStaticMarkup(
      createElement(MagicWandRefinePanel, {
        config: cfg,
        sampleRgba: originalRgba,
        sampleWidth: width,
        sampleHeight: height,
        onChange: noop,
      }),
    );
    expect(activeMarkup).toContain("適用中");
    expect(activeMarkup).not.toContain('data-testid="magic-wand-bypass-banner"');
    expect(activeMarkup).toContain("#FFFFFF");
    expect(activeMarkup).toContain("X: 2% / Y: 2%");
    expect(activeMarkup).toContain('data-testid="magic-wand-partial-readout"');

    // 3. 「ソフト輪郭切り抜き」で被写体（赤い輪上）を指定し、選んだ被写体だけを残す
    const keepSubjectCfg: MagicWandConfig = {
      ...applyMagicWandPreset("soft_edge_cutout", cfg),
      seedX: 16 / (width - 1),
      seedY: 32 / (height - 1),
      featherPx: 0,
    };
    const subjectKept = applyRefinedMaskToRgbaBuffer(originalRgba, width, height, keepSubjectCfg);
    expect(readPixel(subjectKept, width, 16, 32)).toEqual([220, 36, 36, 255]);
    expect(readPixel(subjectKept, width, 2, 2)[3]).toBe(0);
    expect(readPixel(subjectKept, width, 32, 32)[3]).toBe(0);

    // 4. マスター無効化 & リセットで元画像 RGBA と 100% バイト一致へ完全復元
    const bypassedCfg: MagicWandConfig = { ...cfg, enabled: false };
    const restoredByBypass = applyRefinedMaskToRgbaBuffer(originalRgba, width, height, bypassedCfg);
    expect(restoredByBypass).toEqual(immutableSnapshot);
    expect(restoredByBypass).not.toBe(originalRgba);

    const resetCfg = resetMagicWandConfig();
    const restoredByReset = applyRefinedMaskToRgbaBuffer(originalRgba, width, height, resetCfg);
    expect(restoredByReset).toEqual(immutableSnapshot);
    expect(restoredByReset).not.toBe(originalRgba);
  });
});
