import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LayerStylesPanel } from "../features/photo/LayerStylesPanel";
import {
  applyLayerStylePreset,
  applyLayerStylesToRgbaBuffer,
  cloneLayerStyleConfig,
  countEnabledLayerStyles,
  createDefaultLayerStyleConfig,
  hasActiveLayerStyles,
  isMatchingLayerStylePreset,
  LAYER_BEVEL_STYLES,
  LAYER_STROKE_POSITIONS,
  LAYER_STYLE_BLEND_MODES,
  LAYER_STYLE_CATALOG,
  LAYER_STYLE_PRESETS,
  type LayerStyleConfig,
  serializeLayerStyleCssPreview,
  toggleLayerStyleEffect,
  toggleLayerStyleMaster,
  updateLayerStyleEffect,
} from "../features/photo/layerStylesEngine";

/**
 * Creates a transparent canvas with an opaque centered rectangular cutout sprite.
 * Cutout occupies x in [rectStart..rectEnd], y in [rectStart..rectEnd].
 */
function createCutoutSprite(
  width: number,
  height: number,
  rectX0: number,
  rectY0: number,
  rectX1: number,
  rectY1: number,
  r: number,
  g: number,
  b: number,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = rectY0; y <= rectY1; y += 1) {
    for (let x = rectX0; x <= rectX1; x += 1) {
      const idx = (y * width + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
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

function lumaOf(pixel: readonly [number, number, number, number]): number {
  return 0.2126 * pixel[0] + 0.7152 * pixel[1] + 0.0722 * pixel[2];
}

function countChangedPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      diff += 1;
    }
  }
  return diff;
}

describe("Issue #174: Photo 非破壊レイヤースタイル (fx) エンジン & スタジオパネル 利用者シナリオ", () => {
  it("シナリオ 1: 切り抜きスプライトへ 6 種のレイヤースタイル（影・外側/中央/内側縁取り・外側光彩・カラー/グラデーション重ね・ベベル）を適用すると想定領域に正確な画素変化が生じる", () => {
    const width = 48;
    const height = 48;
    // 中央 20x20 の中明度グレー矩形（x=14..33, y=14..33）
    const sprite = createCutoutSprite(width, height, 14, 14, 33, 33, 128, 128, 128);
    const snapshot = new Uint8ClampedArray(sprite);

    // 1. ドロップシャドウ（左上 135° 光源 -> 右下へオフセット影）
    const dropShadowConfig = updateLayerStyleEffect(createDefaultLayerStyleConfig(), "dropShadow", {
      enabled: true,
      colorHex: "#000000",
      opacity: 0.9,
      angleDeg: 135,
      distancePx: 6,
      spreadPct: 15,
      blurPx: 4,
    });
    const withShadow = applyLayerStylesToRgbaBuffer(sprite, width, height, dropShadowConfig);
    expect(sprite).toEqual(snapshot);

    const shadowBottomRight = readPixel(withShadow, width, 36, 36);
    const shadowOppositeTopLeft = readPixel(withShadow, width, 4, 4);
    const shadowCenterFill = readPixel(withShadow, width, 24, 24);
    expect(shadowBottomRight[3]).toBeGreaterThan(40);
    expect(shadowBottomRight[0]).toBeLessThan(15);
    expect(shadowOppositeTopLeft[3]).toBe(0);
    expect(shadowCenterFill).toEqual([128, 128, 128, 255]);

    // 2a. 境界線（外側 Outside）: 輪郭外の近傍に赤縁取り、内部中央は維持
    const outsideStrokeConfig = updateLayerStyleEffect(createDefaultLayerStyleConfig(), "stroke", {
      enabled: true,
      colorHex: "#ff2020",
      opacity: 1,
      sizePx: 4,
      position: "outside",
    });
    const withOutsideStroke = applyLayerStylesToRgbaBuffer(
      sprite,
      width,
      height,
      outsideStrokeConfig,
    );
    const outsideLeft = readPixel(withOutsideStroke, width, 12, 24);
    const outsideRight = readPixel(withOutsideStroke, width, 35, 24);
    const outsideFar = readPixel(withOutsideStroke, width, 2, 2);
    const outsideInnerCenter = readPixel(withOutsideStroke, width, 24, 24);
    expect(outsideLeft[0]).toBeGreaterThan(230);
    expect(outsideLeft[1]).toBeLessThan(40);
    expect(outsideLeft[3]).toBe(255);
    expect(outsideRight[0]).toBeGreaterThan(230);
    expect(outsideRight[3]).toBe(255);
    expect(outsideFar[3]).toBe(0);
    expect(outsideInnerCenter).toEqual([128, 128, 128, 255]);

    // 2b. 境界線（内側 Inside）: 外側透明領域を一切汚さず、内側エッジのみ縁取り
    const insideStrokeConfig = updateLayerStyleEffect(outsideStrokeConfig, "stroke", {
      position: "inside",
      sizePx: 3,
    });
    const withInsideStroke = applyLayerStylesToRgbaBuffer(
      sprite,
      width,
      height,
      insideStrokeConfig,
    );
    expect(readPixel(withInsideStroke, width, 13, 24)[3]).toBe(0);
    expect(readPixel(withInsideStroke, width, 14, 24)[0]).toBeGreaterThan(230);
    expect(readPixel(withInsideStroke, width, 24, 24)).toEqual([128, 128, 128, 255]);

    // 2c. 境界線（中央 Center）: 境界のすぐ外側・すぐ内側の両方に縁取りが出る
    const centerStrokeConfig = updateLayerStyleEffect(outsideStrokeConfig, "stroke", {
      position: "center",
      sizePx: 4,
    });
    const withCenterStroke = applyLayerStylesToRgbaBuffer(
      sprite,
      width,
      height,
      centerStrokeConfig,
    );
    expect(readPixel(withCenterStroke, width, 13, 24)[0]).toBeGreaterThan(230);
    expect(readPixel(withCenterStroke, width, 13, 24)[3]).toBe(255);
    expect(readPixel(withCenterStroke, width, 14, 24)[0]).toBeGreaterThan(230);
    expect(readPixel(withCenterStroke, width, 24, 24)).toEqual([128, 128, 128, 255]);

    // 3. 光彩（外側 Outer Glow）: 上下左右 4 方向すべてにシアン発光ハローが広がる
    const outerGlowConfig = updateLayerStyleEffect(createDefaultLayerStyleConfig(), "outerGlow", {
      enabled: true,
      colorHex: "#00f0ff",
      opacity: 0.95,
      spreadPct: 20,
      blurPx: 8,
    });
    const withOuterGlow = applyLayerStylesToRgbaBuffer(sprite, width, height, outerGlowConfig);
    for (const [gx, gy] of [
      [24, 11],
      [24, 36],
      [11, 24],
      [36, 24],
    ] as const) {
      const px = readPixel(withOuterGlow, width, gx, gy);
      expect(px[3]).toBeGreaterThan(25);
      expect(px[1]).toBeGreaterThan(200);
      expect(px[2]).toBeGreaterThan(200);
      expect(px[0]).toBeLessThan(30);
    }

    // 4. カラーオーバーレイ（通常 & 乗算）: 透過外側は維持しつつ内部を合成
    const colorNormalConfig = updateLayerStyleEffect(
      createDefaultLayerStyleConfig(),
      "colorOverlay",
      {
        enabled: true,
        colorHex: "#20d040",
        opacity: 1,
        blendMode: "normal",
      },
    );
    const withColorNormal = applyLayerStylesToRgbaBuffer(sprite, width, height, colorNormalConfig);
    expect(readPixel(withColorNormal, width, 24, 24)).toEqual([32, 208, 64, 255]);
    expect(readPixel(withColorNormal, width, 4, 4)[3]).toBe(0);

    const colorMultiplyConfig = updateLayerStyleEffect(colorNormalConfig, "colorOverlay", {
      blendMode: "multiply",
    });
    const withColorMultiply = applyLayerStylesToRgbaBuffer(
      sprite,
      width,
      height,
      colorMultiplyConfig,
    );
    const mulCenter = readPixel(withColorMultiply, width, 24, 24);
    expect(mulCenter[1]).toBeGreaterThan(mulCenter[0] + 60);
    expect(mulCenter[1]).toBeLessThan(120); // 0.5 * 0.816 * 255 ~= 104

    // 5. グラデーションオーバーレイ（90° = 上から下へ 赤 -> 青）
    const gradConfig = updateLayerStyleEffect(createDefaultLayerStyleConfig(), "gradientOverlay", {
      enabled: true,
      startHex: "#ff0000",
      endHex: "#0000ff",
      angleDeg: 90,
      opacity: 1,
      blendMode: "normal",
    });
    const withGrad = applyLayerStylesToRgbaBuffer(sprite, width, height, gradConfig);
    const topPx = readPixel(withGrad, width, 24, 15);
    const bottomPx = readPixel(withGrad, width, 24, 32);
    expect(topPx[0]).toBeGreaterThan(topPx[2] + 120);
    expect(bottomPx[2]).toBeGreaterThan(bottomPx[0] + 120);
    expect(readPixel(withGrad, width, 4, 4)[3]).toBe(0);

    // 6. ベベルとエンボス（左上 135° 光源 -> 左上エッジがハイライト、右下エッジがシャドウ）
    const innerBevelConfig = updateLayerStyleEffect(
      createDefaultLayerStyleConfig(),
      "bevelEmboss",
      {
        enabled: true,
        depthPx: 4,
        angleDeg: 135,
        highlightOpacity: 0.9,
        shadowOpacity: 0.9,
        style: "inner",
      },
    );
    const withInnerBevel = applyLayerStylesToRgbaBuffer(sprite, width, height, innerBevelConfig);
    const centerLuma = lumaOf(readPixel(withInnerBevel, width, 24, 24));
    const topLeftRimLuma = lumaOf(readPixel(withInnerBevel, width, 15, 15));
    const bottomRightRimLuma = lumaOf(readPixel(withInnerBevel, width, 32, 32));
    expect(topLeftRimLuma).toBeGreaterThan(centerLuma + 25);
    expect(bottomRightRimLuma).toBeLessThan(centerLuma - 25);

    // 外側ベベルはシルエット外周にも立体エッジを描く
    const outerBevelConfig = updateLayerStyleEffect(innerBevelConfig, "bevelEmboss", {
      style: "outer",
    });
    const withOuterBevel = applyLayerStylesToRgbaBuffer(sprite, width, height, outerBevelConfig);
    expect(readPixel(withOuterBevel, width, 12, 12)[3]).toBeGreaterThan(20);
    expect(readPixel(withOuterBevel, width, 35, 35)[3]).toBeGreaterThan(20);
  });

  it("シナリオ 2: 全スタイル有効時の非破壊保証・マスター fx 無効化＆リセットで元 RGBA バッファへ 1 バイト単位で完全復元し、全 5 プロプリセットが有効に機能する", () => {
    const width = 48;
    const height = 48;
    const source = createCutoutSprite(width, height, 14, 14, 33, 33, 210, 180, 90);
    const untouchedCopy = new Uint8ClampedArray(source);

    // 全 6 スタイルを同時有効化しても元バッファは一切破壊されない
    let allEnabled: LayerStyleConfig = createDefaultLayerStyleConfig();
    for (const item of LAYER_STYLE_CATALOG) {
      allEnabled = toggleLayerStyleEffect(allEnabled, item.key, true);
    }
    expect(countEnabledLayerStyles(allEnabled)).toBe(6);
    expect(hasActiveLayerStyles(allEnabled)).toBe(true);

    const renderedAll = applyLayerStylesToRgbaBuffer(source, width, height, allEnabled);
    expect(source).toEqual(untouchedCopy);
    expect(countChangedPixels(source, renderedAll)).toBeGreaterThan(200);

    // マスター fx をオフにすると、個別設定を保持したまま元 RGBA バッファへ完全一致する
    const bypassed = toggleLayerStyleMaster(allEnabled);
    expect(bypassed.enabled).toBe(false);
    expect(countEnabledLayerStyles(bypassed)).toBe(6);
    expect(hasActiveLayerStyles(bypassed)).toBe(false);

    const renderedBypassed = applyLayerStylesToRgbaBuffer(source, width, height, bypassed);
    expect(renderedBypassed).toEqual(source);
    expect(renderedBypassed).not.toBe(source);

    const bypassedCss = serializeLayerStyleCssPreview(bypassed);
    expect(bypassedCss.filter).toBe("none");
    expect(bypassedCss.boxShadow).toBe("none");
    expect(bypassedCss.activeLabels).toEqual([]);

    // リセットしても元 RGBA バッファへ完全一致する
    const resetConfig = createDefaultLayerStyleConfig();
    expect(countEnabledLayerStyles(resetConfig)).toBe(0);
    const renderedReset = applyLayerStylesToRgbaBuffer(source, width, height, resetConfig);
    expect(renderedReset).toEqual(source);

    // 5 種のプロ用プリセットすべてが登録され、それぞれ実ピクセルへ明確な視覚効果と CSS プレビューを生成する
    expect(LAYER_STYLE_PRESETS.map((p) => p.id)).toEqual([
      "youtube-punch-title",
      "neon-cyber-glow",
      "gold-metallic-emboss",
      "sticker-cutout",
      "editorial-soft-shadow",
    ]);

    for (const preset of LAYER_STYLE_PRESETS) {
      const presetConfig = applyLayerStylePreset(preset.id);
      expect(isMatchingLayerStylePreset(presetConfig, preset.id)).toBe(true);
      const out = applyLayerStylesToRgbaBuffer(source, width, height, presetConfig);
      expect(countChangedPixels(source, out)).toBeGreaterThan(50);

      const css = serializeLayerStyleCssPreview(presetConfig);
      expect(css.activeLabels.length).toBeGreaterThan(0);
      expect(css.filter !== "none" || css.boxShadow !== "none").toBe(true);
    }
  });

  it("シナリオ 3: LayerStylesPanel の一連の制作フロー（プリセット適用 → 個別スタイル切替・境界線サイズ/色編集 → コピー＆別レイヤー貼付 → リセット）と全 6 スタイル UI 描画", () => {
    const noop = () => {};

    // 1. レイヤー A へ YouTube サムネ強縁取り＋影 プリセットを適用
    let layerAStyle = applyLayerStylePreset("youtube-punch-title");
    expect(layerAStyle.stroke.enabled).toBe(true);
    expect(layerAStyle.stroke.position).toBe("outside");
    expect(layerAStyle.dropShadow.enabled).toBe(true);
    expect(countEnabledLayerStyles(layerAStyle)).toBe(2);

    // 2. 個別スタイルを切替・境界線のサイズと色をカスタマイズ
    layerAStyle = toggleLayerStyleEffect(layerAStyle, "outerGlow", true);
    layerAStyle = updateLayerStyleEffect(layerAStyle, "stroke", {
      sizePx: 10,
      colorHex: "#ffdd00",
    });
    expect(countEnabledLayerStyles(layerAStyle)).toBe(3);
    expect(layerAStyle.stroke.sizePx).toBe(10);
    expect(layerAStyle.stroke.colorHex).toBe("#ffdd00");

    // 3. スタイルコピー（ディープクローン）後、レイヤー A を追加編集してもコピー済みスタイルは不変
    const clipboardStyle = cloneLayerStyleConfig(layerAStyle);
    layerAStyle = updateLayerStyleEffect(layerAStyle, "stroke", {
      sizePx: 2,
      colorHex: "#000000",
    });
    expect(clipboardStyle.stroke.sizePx).toBe(10);
    expect(clipboardStyle.stroke.colorHex).toBe("#ffdd00");

    // 4. レイヤー B へペーストし、同一設定で適用されたあとリセットで初期状態へ戻せる
    let layerBStyle = createDefaultLayerStyleConfig();
    expect(countEnabledLayerStyles(layerBStyle)).toBe(0);

    // コピー前は貼付ボタンが無効 (disabled)
    const beforeCopyMarkup = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: layerBStyle,
        copiedStyle: null,
        layerName: "サブタイトル文字",
        onChange: noop,
      }),
    );
    expect(beforeCopyMarkup).toContain('data-testid="layer-styles-panel"');
    expect(beforeCopyMarkup).toContain("サブタイトル文字");
    expect(beforeCopyMarkup).toContain("0/6");
    expect(beforeCopyMarkup).toMatch(/disabled=""[^>]*data-testid="layer-styles-paste-button"/);

    // ペースト実行
    layerBStyle = cloneLayerStyleConfig(clipboardStyle);
    expect(layerBStyle).toEqual(clipboardStyle);
    expect(layerBStyle.stroke.sizePx).toBe(10);
    expect(layerBStyle.stroke.colorHex).toBe("#ffdd00");
    expect(layerBStyle.outerGlow.enabled).toBe(true);

    // コピー済みスタイル有り + 境界線エディタ表示時の SSR 確認
    const strokeMarkup = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: layerBStyle,
        copiedStyle: clipboardStyle,
        layerName: "メイン見出しタイトル",
        defaultActiveStyle: "stroke",
        onChange: noop,
      }),
    );
    expect(strokeMarkup).toContain("メイン見出しタイトル");
    expect(strokeMarkup).toContain("3/6");
    expect(strokeMarkup).toContain("fx 有効");
    expect(strokeMarkup).toContain('data-testid="layer-styles-preview-badge"');
    expect(strokeMarkup).toContain('data-testid="layer-styles-preview-sample"');
    expect(strokeMarkup).toContain('data-testid="layer-styles-copy-button"');
    expect(strokeMarkup).toContain('data-testid="layer-styles-paste-button"');
    expect(strokeMarkup).toContain('data-testid="layer-styles-reset-button"');
    expect(strokeMarkup).not.toMatch(/disabled=""[^>]*data-testid="layer-styles-paste-button"/);

    // 全 5 プリセットボタンと全 6 スタイルチェックリストが表示される
    for (const preset of LAYER_STYLE_PRESETS) {
      expect(strokeMarkup).toContain(`data-layer-style-preset="${preset.id}"`);
      expect(strokeMarkup).toContain(preset.label);
    }
    for (const item of LAYER_STYLE_CATALOG) {
      expect(strokeMarkup).toContain(`data-layer-style-row="${item.key}"`);
      expect(strokeMarkup).toContain(`data-layer-style-checkbox="${item.key}"`);
      expect(strokeMarkup).toContain(`data-layer-style-select="${item.key}"`);
      expect(strokeMarkup).toContain(item.label);
    }

    // 境界線の 3 位置ボタンとカスタム値が反映されている
    for (const pos of LAYER_STROKE_POSITIONS) {
      expect(strokeMarkup).toContain(`data-testid="stroke-position-${pos.id}"`);
    }
    expect(strokeMarkup).toContain("#ffdd00");
    expect(strokeMarkup).toContain("10px");

    // 残り 5 スタイルのパラメータエディタ固有 UI を確認
    const dropShadowHtml = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: layerBStyle,
        defaultActiveStyle: "dropShadow",
        onChange: noop,
      }),
    );
    expect(dropShadowHtml).toContain('data-testid="drop-shadow-color"');
    expect(dropShadowHtml).toContain("スプレッド");

    const outerGlowHtml = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: layerBStyle,
        defaultActiveStyle: "outerGlow",
        onChange: noop,
      }),
    );
    expect(outerGlowHtml).toContain('data-testid="outer-glow-color"');
    expect(outerGlowHtml).toContain("発光色");

    const colorOverlayHtml = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: toggleLayerStyleEffect(layerBStyle, "colorOverlay", true),
        defaultActiveStyle: "colorOverlay",
        onChange: noop,
      }),
    );
    expect(colorOverlayHtml).toContain('data-testid="color-overlay-color"');
    for (const mode of LAYER_STYLE_BLEND_MODES) {
      expect(colorOverlayHtml).toContain(`data-testid="color-overlay-blend-${mode.id}"`);
    }

    const gradOverlayHtml = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: toggleLayerStyleEffect(layerBStyle, "gradientOverlay", true),
        defaultActiveStyle: "gradientOverlay",
        onChange: noop,
      }),
    );
    expect(gradOverlayHtml).toContain('data-testid="gradient-overlay-preview-bar"');
    expect(gradOverlayHtml).toContain('data-testid="gradient-overlay-start-color"');
    expect(gradOverlayHtml).toContain('data-testid="gradient-overlay-end-color"');

    const bevelHtml = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: toggleLayerStyleEffect(layerBStyle, "bevelEmboss", true),
        defaultActiveStyle: "bevelEmboss",
        onChange: noop,
      }),
    );
    for (const style of LAYER_BEVEL_STYLES) {
      expect(bevelHtml).toContain(`data-testid="bevel-style-${style.id}"`);
    }
    expect(bevelHtml).toContain("ハイライト");
    expect(bevelHtml).toContain("シャドウ");

    // マスター fx 無効化時のバイパスバナー表示確認
    const bypassedHtml = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: toggleLayerStyleMaster(layerBStyle),
        onChange: noop,
      }),
    );
    expect(bypassedHtml).toContain("fx 無効");
    expect(bypassedHtml).toContain('data-testid="layer-styles-bypass-banner"');
    expect(bypassedHtml).toContain("バイパス中");

    // リセットで初期状態へ完全復帰
    layerBStyle = createDefaultLayerStyleConfig();
    expect(countEnabledLayerStyles(layerBStyle)).toBe(0);
    expect(hasActiveLayerStyles(layerBStyle)).toBe(false);
  });
});
