import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CropStraightenPanel } from "../features/photo/CropStraightenPanel";
import {
  applyCropStraightenToRgbaBuffer,
  CROP_ASPECT_PRESETS,
  CROP_GUIDE_OVERLAYS,
  type CropAspectPresetId,
  type CropStraightenConfig,
  computeEffectiveCropOutputDimensions,
  computeMaxInscribedRect,
  constrainCropRectToAspect,
  createDefaultCropStraightenConfig,
  hasActiveCropStraighten,
  isIdentityCropStraightenConfig,
  resetCropStraightenConfig,
  rotateCrop90,
  selectCropAspectPreset,
  setAutoConstrainedInscribed,
  setCropGuideOverlay,
  setStraightenAngle,
  swapCropOrientation,
  toggleCropFlip,
  toggleCropStraightenEnabled,
  updateCropRect,
} from "../features/photo/cropStraightenEngine";

/**
 * Creates an opaque RGBA test photo divided into 4 color-coded quadrants:
 * - Top-Left:     Red    (240, 40, 40, 255)
 * - Top-Right:    Green  (40, 220, 60, 255)
 * - Bottom-Left:  Blue   (40, 80, 240, 255)
 * - Bottom-Right: Yellow (240, 220, 40, 255)
 */
function createQuadrantMarkerImage(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const halfW = width / 2;
  const halfH = height / 2;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const isRight = x >= halfW;
      const isBottom = y >= halfH;

      if (!isRight && !isBottom) {
        rgba[idx] = 240;
        rgba[idx + 1] = 40;
        rgba[idx + 2] = 40;
      } else if (isRight && !isBottom) {
        rgba[idx] = 40;
        rgba[idx + 1] = 220;
        rgba[idx + 2] = 60;
      } else if (!isRight && isBottom) {
        rgba[idx] = 40;
        rgba[idx + 1] = 80;
        rgba[idx + 2] = 240;
      } else {
        rgba[idx] = 240;
        rgba[idx + 1] = 220;
        rgba[idx + 2] = 40;
      }
      rgba[idx + 3] = 255;
    }
  }

  return rgba;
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

describe("Issue #180: Photo 非破壊切り抜き・水平傾き補正・90°回転・反転エンジン & スタジオパネル 利用者シナリオ", () => {
  it("シナリオ 1: 定番比率プリセット（1:1・16:9・9:16・4:5・3:2・4:3・21:9・元比率）を選ぶとキャンバス境界内で比率を厳密に保つ切り抜き矩形と出力解像度が算出される", () => {
    const canvasW = 1920;
    const canvasH = 1080;
    const base = createDefaultCropStraightenConfig();

    const expectedCases: ReadonlyArray<{
      preset: CropAspectPresetId;
      expectedRatio: number;
      expectedOutW: number;
      expectedOutH: number;
    }> = [
      { preset: "1:1", expectedRatio: 1, expectedOutW: 1080, expectedOutH: 1080 },
      { preset: "16:9", expectedRatio: 16 / 9, expectedOutW: 1920, expectedOutH: 1080 },
      { preset: "9:16", expectedRatio: 9 / 16, expectedOutW: 608, expectedOutH: 1080 },
      { preset: "4:5", expectedRatio: 4 / 5, expectedOutW: 864, expectedOutH: 1080 },
      { preset: "3:2", expectedRatio: 3 / 2, expectedOutW: 1620, expectedOutH: 1080 },
      { preset: "4:3", expectedRatio: 4 / 3, expectedOutW: 1440, expectedOutH: 1080 },
      { preset: "21:9", expectedRatio: 21 / 9, expectedOutW: 1920, expectedOutH: 823 },
      { preset: "original", expectedRatio: 1920 / 1080, expectedOutW: 1920, expectedOutH: 1080 },
    ];

    for (const tc of expectedCases) {
      const next = selectCropAspectPreset(base, tc.preset, canvasW, canvasH);
      const dims = computeEffectiveCropOutputDimensions(canvasW, canvasH, next);

      // 正規化矩形は必ず [0, 1] 境界内に収まる
      expect(next.rect.x).toBeGreaterThanOrEqual(-1e-9);
      expect(next.rect.y).toBeGreaterThanOrEqual(-1e-9);
      expect(next.rect.x + next.rect.width).toBeLessThanOrEqual(1 + 1e-9);
      expect(next.rect.y + next.rect.height).toBeLessThanOrEqual(1 + 1e-9);

      // 正規化矩形の実ピクセル比率がプリセット比率と一致する
      const actualRatio = (next.rect.width * canvasW) / (next.rect.height * canvasH);
      expect(actualRatio).toBeCloseTo(tc.expectedRatio, 6);

      // 出力解像度が期待値と一致する
      expect(dims.width).toBe(tc.expectedOutW);
      expect(dims.height).toBe(tc.expectedOutH);
    }

    // プリセットを連続切替（1:1 -> 9:16 -> 16:9）しても切り抜き枠が縮小し続けない
    let chained = selectCropAspectPreset(base, "1:1", canvasW, canvasH);
    chained = selectCropAspectPreset(chained, "9:16", canvasW, canvasH);
    chained = selectCropAspectPreset(chained, "16:9", canvasW, canvasH);
    const chainedDims = computeEffectiveCropOutputDimensions(canvasW, canvasH, chained);
    expect(chainedDims.width).toBe(1920);
    expect(chainedDims.height).toBe(1080);

    // 境界外へドラッグしようとしても constrainCropRectToAspect が境界内かつ比率厳守で収める
    const customBounds = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
    const constrained = constrainCropRectToAspect(
      { x: 0.85, y: 0.85, width: 0.6, height: 0.6 },
      canvasW,
      canvasH,
      4 / 5,
      customBounds,
    );
    expect(constrained.x).toBeGreaterThanOrEqual(customBounds.x - 1e-9);
    expect(constrained.y).toBeGreaterThanOrEqual(customBounds.y - 1e-9);
    expect(constrained.x + constrained.width).toBeLessThanOrEqual(
      customBounds.x + customBounds.width + 1e-9,
    );
    expect(constrained.y + constrained.height).toBeLessThanOrEqual(
      customBounds.y + customBounds.height + 1e-9,
    );
    expect((constrained.width * canvasW) / (constrained.height * canvasH)).toBeCloseTo(4 / 5, 6);
  });

  it("シナリオ 2: 水平傾き補正（+12° / -25° / +45°）の自動内側収めで四隅の黒・透明余白がゼロになり、90°回転と左右上下反転で4象限マーカーが正確な位置へ写像される", () => {
    const srcW = 120;
    const srcH = 80;
    const photo = createQuadrantMarkerImage(srcW, srcH);

    // 1. +12° / -25° / +45° のすべてで自動内側収めが最大内接矩形を算出し、全出力ピクセルに余白（alpha < 255）が 0 個
    for (const angleDeg of [12, -25, 45]) {
      const inscribed = computeMaxInscribedRect(srcW, srcH, angleDeg);
      expect(inscribed.width).toBeGreaterThan(10);
      expect(inscribed.height).toBeGreaterThan(10);
      expect(inscribed.width).toBeLessThan(srcW);
      expect(inscribed.height).toBeLessThan(srcH);

      // 回転された内接矩形の 4 隅すべてが元矩形の内部に収まることを幾何検証
      const rad = (Math.abs(angleDeg) * Math.PI) / 180;
      const halfA = inscribed.width / 2;
      const halfB = inscribed.height / 2;
      expect(halfA * Math.cos(rad) + halfB * Math.sin(rad)).toBeLessThanOrEqual(srcW / 2 + 1e-6);
      expect(halfA * Math.sin(rad) + halfB * Math.cos(rad)).toBeLessThanOrEqual(srcH / 2 + 1e-6);

      const straightenedCfg = setStraightenAngle(
        createDefaultCropStraightenConfig(),
        angleDeg,
        srcW,
        srcH,
      );
      expect(straightenedCfg.autoConstrainedInscribed).toBe(true);

      const rendered = applyCropStraightenToRgbaBuffer(photo, srcW, srcH, straightenedCfg);
      expect(rendered.width).toBeGreaterThan(10);
      expect(rendered.height).toBeGreaterThan(10);

      let outOfBoundsPixels = 0;
      for (let i = 0; i < rendered.data.length; i += 4) {
        if (rendered.data[i + 3] < 255) {
          outOfBoundsPixels += 1;
        }
      }
      expect(outOfBoundsPixels).toBe(0);
    }

    // 自動内側収めを OFF にして全体（0..1）を +20° 傾けると四隅に透明余白が現れる（対照検証）
    const unconstrainedCfg: CropStraightenConfig = {
      ...createDefaultCropStraightenConfig(),
      straightenDeg: 20,
      autoConstrainedInscribed: false,
      rect: { x: 0, y: 0, width: 1, height: 1 },
    };
    const renderedUnconstrained = applyCropStraightenToRgbaBuffer(
      photo,
      srcW,
      srcH,
      unconstrainedCfg,
    );
    expect(readPixel(renderedUnconstrained.data, renderedUnconstrained.width, 0, 0)[3]).toBe(0);
    expect(
      readPixel(
        renderedUnconstrained.data,
        renderedUnconstrained.width,
        renderedUnconstrained.width - 1,
        0,
      )[3],
    ).toBe(0);

    // 2. 時計回り 90° 回転: (120x80 -> 80x120)
    // 元: TL=赤, TR=緑, BL=青, BR=黄 -> 90°CW後: TL=青, TR=赤, BL=黄, BR=緑
    const rotCwCfg = rotateCrop90(createDefaultCropStraightenConfig(), "cw", srcW, srcH);
    const rotCw = applyCropStraightenToRgbaBuffer(photo, srcW, srcH, rotCwCfg);
    expect(rotCw.width).toBe(srcH);
    expect(rotCw.height).toBe(srcW);
    expect(readPixel(rotCw.data, rotCw.width, 2, 2)).toEqual([40, 80, 240, 255]); // 青
    expect(readPixel(rotCw.data, rotCw.width, rotCw.width - 3, 2)).toEqual([240, 40, 40, 255]); // 赤
    expect(readPixel(rotCw.data, rotCw.width, 2, rotCw.height - 3)).toEqual([240, 220, 40, 255]); // 黄
    expect(readPixel(rotCw.data, rotCw.width, rotCw.width - 3, rotCw.height - 3)).toEqual([
      40, 220, 60, 255,
    ]); // 緑

    // 3. 反時計回り 90° 回転: (120x80 -> 80x120)
    // 元: TL=赤, TR=緑, BL=青, BR=黄 -> 90°CCW後: TL=緑, TR=黄, BL=赤, BR=青
    const rotCcwCfg = rotateCrop90(createDefaultCropStraightenConfig(), "ccw", srcW, srcH);
    const rotCcw = applyCropStraightenToRgbaBuffer(photo, srcW, srcH, rotCcwCfg);
    expect(rotCcw.width).toBe(srcH);
    expect(rotCcw.height).toBe(srcW);
    expect(readPixel(rotCcw.data, rotCcw.width, 2, 2)).toEqual([40, 220, 60, 255]); // 緑
    expect(readPixel(rotCcw.data, rotCcw.width, rotCcw.width - 3, 2)).toEqual([240, 220, 40, 255]); // 黄
    expect(readPixel(rotCcw.data, rotCcw.width, 2, rotCcw.height - 3)).toEqual([240, 40, 40, 255]); // 赤
    expect(readPixel(rotCcw.data, rotCcw.width, rotCcw.width - 3, rotCcw.height - 3)).toEqual([
      40, 80, 240, 255,
    ]); // 青

    // 4. 左右反転: TL=緑, TR=赤, BL=黄, BR=青
    const flipHCfg = toggleCropFlip(createDefaultCropStraightenConfig(), "horizontal");
    const flippedH = applyCropStraightenToRgbaBuffer(photo, srcW, srcH, flipHCfg);
    expect(flippedH.width).toBe(srcW);
    expect(flippedH.height).toBe(srcH);
    expect(readPixel(flippedH.data, flippedH.width, 2, 2)).toEqual([40, 220, 60, 255]);
    expect(readPixel(flippedH.data, flippedH.width, flippedH.width - 3, 2)).toEqual([
      240, 40, 40, 255,
    ]);
    expect(readPixel(flippedH.data, flippedH.width, 2, flippedH.height - 3)).toEqual([
      240, 220, 40, 255,
    ]);
    expect(
      readPixel(flippedH.data, flippedH.width, flippedH.width - 3, flippedH.height - 3),
    ).toEqual([40, 80, 240, 255]);

    // 5. 上下反転: TL=青, TR=黄, BL=赤, BR=緑
    const flipVCfg = toggleCropFlip(createDefaultCropStraightenConfig(), "vertical");
    const flippedV = applyCropStraightenToRgbaBuffer(photo, srcW, srcH, flipVCfg);
    expect(readPixel(flippedV.data, flippedV.width, 2, 2)).toEqual([40, 80, 240, 255]);
    expect(readPixel(flippedV.data, flippedV.width, flippedV.width - 3, 2)).toEqual([
      240, 220, 40, 255,
    ]);
    expect(readPixel(flippedV.data, flippedV.width, 2, flippedV.height - 3)).toEqual([
      240, 40, 40, 255,
    ]);
    expect(
      readPixel(flippedV.data, flippedV.width, flippedV.width - 3, flippedV.height - 3),
    ).toEqual([40, 220, 60, 255]);

    // 6. 90°CW + 左右反転の複合変換: 90°CW後の TL=青, TR=赤 -> 左右反転で TL=赤, TR=青, BL=緑, BR=黄
    const rotAndFlipCfg = toggleCropFlip(rotCwCfg, "horizontal");
    const rotAndFlip = applyCropStraightenToRgbaBuffer(photo, srcW, srcH, rotAndFlipCfg);
    expect(readPixel(rotAndFlip.data, rotAndFlip.width, 2, 2)).toEqual([240, 40, 40, 255]); // 赤
    expect(readPixel(rotAndFlip.data, rotAndFlip.width, rotAndFlip.width - 3, 2)).toEqual([
      40, 80, 240, 255,
    ]); // 青
    expect(readPixel(rotAndFlip.data, rotAndFlip.width, 2, rotAndFlip.height - 3)).toEqual([
      40, 220, 60, 255,
    ]); // 緑
    expect(
      readPixel(rotAndFlip.data, rotAndFlip.width, rotAndFlip.width - 3, rotAndFlip.height - 3),
    ).toEqual([240, 220, 40, 255]); // 黄
  });

  it("シナリオ 3: 非破壊リセット・バイパスによる1バイト単位の完全復元と CropStraightenPanel の一連の構図調整フロー", () => {
    const canvasW = 1920;
    const canvasH = 1080;
    const sampleW = 64;
    const sampleH = 48;
    const originalRgba = createQuadrantMarkerImage(sampleW, sampleH);
    const snapshot = new Uint8ClampedArray(originalRgba);
    const noop = () => {};

    // 1. 初期状態は変更なし（元キャンバスそのまま）
    let cfg = createDefaultCropStraightenConfig();
    expect(isIdentityCropStraightenConfig(cfg)).toBe(true);
    expect(hasActiveCropStraighten(cfg)).toBe(false);

    const initialMarkup = renderToStaticMarkup(
      createElement(CropStraightenPanel, {
        canvasWidth: canvasW,
        canvasHeight: canvasH,
        config: cfg,
        onChange: noop,
      }),
    );
    expect(initialMarkup).toContain('data-testid="crop-straighten-panel"');
    expect(initialMarkup).toContain("1920 × 1080 px");
    expect(initialMarkup).toContain("元のまま");
    expect(initialMarkup).toContain('data-testid="crop-guide-lines-thirds"');
    expect(initialMarkup).toContain('data-testid="crop-straighten-ruler"');
    expect(initialMarkup).toContain('data-testid="crop-swap-orientation-button"');
    expect(initialMarkup).toContain('data-testid="crop-rotate-ccw-button"');
    expect(initialMarkup).toContain('data-testid="crop-rotate-cw-button"');
    expect(initialMarkup).toContain('data-testid="crop-flip-h-button"');
    expect(initialMarkup).toContain('data-testid="crop-flip-v-button"');
    expect(initialMarkup).toContain('data-testid="crop-apply-button"');
    expect(initialMarkup).toContain('data-testid="crop-reset-button"');

    // 全 9 比率プリセットと全 5 ガイドオーバーレイが描画されている
    for (const preset of CROP_ASPECT_PRESETS) {
      expect(initialMarkup).toContain(`data-crop-aspect-preset="${preset.id}"`);
      expect(initialMarkup).toContain(preset.label);
    }
    for (const guide of CROP_GUIDE_OVERLAYS) {
      expect(initialMarkup).toContain(`data-crop-guide="${guide.id}"`);
      expect(initialMarkup).toContain(guide.label);
    }

    // 2. 16:9 -> 横↔縦スワップで 9:16 縦構図へ切替 -> 傾き +8.5° -> 右90°回転 -> 左右反転 -> 黄金比ガイドへ変更
    cfg = selectCropAspectPreset(cfg, "16:9", canvasW, canvasH);
    cfg = swapCropOrientation(cfg, canvasW, canvasH);
    expect(cfg.aspectPreset).toBe("9:16");

    cfg = setStraightenAngle(cfg, 8.5, canvasW, canvasH);
    cfg = rotateCrop90(cfg, "cw", canvasW, canvasH);
    cfg = toggleCropFlip(cfg, "horizontal");
    cfg = setCropGuideOverlay(cfg, "golden");
    cfg = updateCropRect(
      cfg,
      {
        x: cfg.rect.x + 0.02,
        y: cfg.rect.y,
        width: cfg.rect.width,
        height: cfg.rect.height,
      },
      canvasW,
      canvasH,
    );
    expect(hasActiveCropStraighten(cfg)).toBe(true);

    const activeDims = computeEffectiveCropOutputDimensions(canvasW, canvasH, cfg);
    const activeMarkup = renderToStaticMarkup(
      createElement(CropStraightenPanel, {
        canvasWidth: canvasW,
        canvasHeight: canvasH,
        config: cfg,
        onChange: noop,
      }),
    );
    expect(activeMarkup).toContain("適用中");
    expect(activeMarkup).toContain(`${activeDims.width} × ${activeDims.height} px`);
    expect(activeMarkup).toContain("+8.5°");
    expect(activeMarkup).toContain("回転 90°");
    expect(activeMarkup).toContain("左右反転");
    expect(activeMarkup).toContain('data-testid="crop-guide-lines-golden"');

    // 対角線・方眼ガイドも切替描画できる
    const diagonalMarkup = renderToStaticMarkup(
      createElement(CropStraightenPanel, {
        canvasWidth: canvasW,
        canvasHeight: canvasH,
        config: setCropGuideOverlay(cfg, "diagonal"),
        onChange: noop,
      }),
    );
    expect(diagonalMarkup).toContain('data-testid="crop-guide-lines-diagonal"');

    // 自動内側収め OFF への切替も反映される
    const offInscribedCfg = setAutoConstrainedInscribed(cfg, false, canvasW, canvasH);
    expect(offInscribedCfg.autoConstrainedInscribed).toBe(false);

    // 実バッファ適用しても元バッファは 1 バイトも破壊されない
    const transformed = applyCropStraightenToRgbaBuffer(originalRgba, sampleW, sampleH, cfg);
    expect(originalRgba).toEqual(snapshot);
    expect(transformed.width).not.toBe(sampleW);

    // 3. バイパス（無効化）すると設定を保持したまま元画像・元解像度へ 1 バイト単位で完全一致する
    const bypassedCfg = toggleCropStraightenEnabled(cfg);
    expect(bypassedCfg.enabled).toBe(false);
    expect(bypassedCfg.straightenDeg).toBe(8.5);
    expect(bypassedCfg.flipHorizontal).toBe(true);

    const bypassedOut = applyCropStraightenToRgbaBuffer(
      originalRgba,
      sampleW,
      sampleH,
      bypassedCfg,
    );
    expect(bypassedOut.width).toBe(sampleW);
    expect(bypassedOut.height).toBe(sampleH);
    expect(bypassedOut.data).toEqual(originalRgba);
    expect(bypassedOut.data).not.toBe(originalRgba);

    const bypassedMarkup = renderToStaticMarkup(
      createElement(CropStraightenPanel, {
        canvasWidth: canvasW,
        canvasHeight: canvasH,
        config: bypassedCfg,
        onChange: noop,
      }),
    );
    expect(bypassedMarkup).toContain('data-testid="crop-straighten-bypass-banner"');
    expect(bypassedMarkup).toContain("1920 × 1080 px");

    // 4. リセットすると設定が初期化され、元画像・元解像度へ 1 バイト単位で完全復元される
    const resetCfg = resetCropStraightenConfig();
    expect(isIdentityCropStraightenConfig(resetCfg)).toBe(true);
    expect(hasActiveCropStraighten(resetCfg)).toBe(false);

    const resetOut = applyCropStraightenToRgbaBuffer(originalRgba, sampleW, sampleH, resetCfg);
    expect(resetOut.width).toBe(sampleW);
    expect(resetOut.height).toBe(sampleH);
    expect(resetOut.data).toEqual(originalRgba);
    expect(resetOut.data).not.toBe(originalRgba);
  });
});
