import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChromaKeyPanel } from "../features/keying/ChromaKeyPanel";
import {
  applyKeyerPreset,
  applyKeyerToImageData,
  applySpillSuppressionToRgb,
  buildFfmpegKeyerFilter,
  compositeRgbaOverBackground,
  computeRec709Luma,
  createDefaultKeyerConfig,
  KEY_COLOR_SWATCHES,
  KEYER_PRESETS,
  type RgbaImageData,
} from "../features/keying/keyerMath";

function createFilledImage(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
): RgbaImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const idx = i * 4;
    data[idx] = rgba[0];
    data[idx + 1] = rgba[1];
    data[idx + 2] = rgba[2];
    data[idx + 3] = rgba[3];
  }
  return { width, height, data };
}

function setPixel(
  img: RgbaImageData,
  x: number,
  y: number,
  rgba: readonly [number, number, number, number],
): void {
  const idx = (y * img.width + x) * 4;
  img.data[idx] = rgba[0];
  img.data[idx + 1] = rgba[1];
  img.data[idx + 2] = rgba[2];
  img.data[idx + 3] = rgba[3];
}

function getPixel(img: RgbaImageData, x: number, y: number): [number, number, number, number] {
  const idx = (y * img.width + x) * 4;
  return [img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3]];
}

describe("Issue #119: グリーンバック透過クロマキー / ルマキー / スピル抑制 / エッジ補正スタジオ 利用者シナリオ", () => {
  it("シナリオ 1: グリーンバック上の赤被写体へ Chroma Key 適用 → 緑背景が完全透過(alpha=0)・赤被写体が不透明(alpha=255)・背景画像が透けて合成される", () => {
    // 12x12 グリーンバック (#00b140 = 0,177,64) の中央 4x4 に赤被写体 (220,36,42) を配置
    const source = createFilledImage(12, 12, [0, 177, 64, 255]);
    for (let y = 4; y < 8; y += 1) {
      for (let x = 4; x < 8; x += 1) {
        setPixel(source, x, y, [220, 36, 42, 255]);
      }
    }

    // 合成用の青系スタジオ背景画像 (30, 90, 210)
    const studioBg = createFilledImage(12, 12, [30, 90, 210, 255]);

    const config = applyKeyerPreset(createDefaultKeyerConfig(), "green_screen");
    const result = applyKeyerToImageData(source, config, { kind: "image", image: studioBg });

    // 緑背景ピクセルは完全透過 (alpha = 0)
    expect(getPixel(result.keyed, 1, 1)[3]).toBe(0);
    expect(getPixel(result.keyed, 10, 10)[3]).toBe(0);

    // 赤被写体ピクセルは完全不透明 (alpha = 255) のまま赤色を保持
    const redSubject = getPixel(result.keyed, 5, 5);
    expect(redSubject[3]).toBe(255);
    expect(redSubject[0]).toBeGreaterThan(200);
    expect(redSubject[1]).toBeLessThan(60);

    // 背景画像と合成した結果では、緑背景だった位置に背景画像の色 (30, 90, 210) がそのまま透けて見える
    expect(getPixel(result.display, 1, 1)).toEqual([30, 90, 210, 255]);
    expect(getPixel(result.display, 5, 5)).toEqual([220, 36, 42, 255]);

    // 単独の合成ユーティリティでも同一の合成結果が得られる
    const recomposited = compositeRgbaOverBackground(result.keyed, {
      kind: "solid",
      rgba: [240, 200, 40, 255],
    });
    expect(getPixel(recomposited, 0, 0)).toEqual([240, 200, 40, 255]);
    expect(getPixel(recomposited, 6, 6)[0]).toBeGreaterThan(200);

    // マット反転 (Invert Matte) では緑背景が不透明・赤被写体が透過に逆転する
    const inverted = applyKeyerToImageData(source, { ...config, invertMatte: true });
    expect(getPixel(inverted.keyed, 1, 1)[3]).toBe(255);
    expect(getPixel(inverted.keyed, 5, 5)[3]).toBe(0);

    // マット収縮 (Matte Choke > 0) は被写体エッジを内側へ 1px 削り込む
    const choked = applyKeyerToImageData(source, { ...config, matteChoke: 0.25 });
    expect(getPixel(choked.keyed, 4, 4)[3]).toBe(0);
    expect(getPixel(choked.keyed, 5, 5)[3]).toBe(255);

    // ビューモード: アルファマット白黒表示 & キー品質診断表示 (Status)
    const matteView = applyKeyerToImageData(source, { ...config, viewMode: "matte" });
    expect(getPixel(matteView.display, 1, 1)).toEqual([0, 0, 0, 255]);
    expect(getPixel(matteView.display, 5, 5)).toEqual([255, 255, 255, 255]);

    const statusView = applyKeyerToImageData(source, { ...config, viewMode: "status" });
    expect(getPixel(statusView.display, 1, 1)).toEqual([0, 0, 0, 255]);
    expect(getPixel(statusView.display, 5, 5)).toEqual([255, 255, 255, 255]);

    // FFmpeg フィルタ式生成（chromakey / colorkey + despill）
    const ffmpegChroma = buildFfmpegKeyerFilter(config);
    expect(ffmpegChroma).toContain("chromakey=color=0x00b140");
    expect(ffmpegChroma).toContain("despill=type=green");

    const ffmpegColorkey = buildFfmpegKeyerFilter(config, { chromaFilter: "colorkey" });
    expect(ffmpegColorkey).toContain("colorkey=color=0x00b140");
  });

  it("シナリオ 2: 緑のスピル（縁かぶり）があるピクセルへ Spill Suppression 適用 → 緑成分超過が抑えられ明度を維持して自然な輪郭へ補正される", () => {
    const greenKey: [number, number, number] = [0, 177 / 255, 64 / 255];
    // 肌色・ニュートラル輪郭に強い緑かぶりが乗ったピクセル
    const spilledPixel: [number, number, number] = [0.52, 0.78, 0.36];
    const lumaBefore = computeRec709Luma(...spilledPixel);
    const greenExcessBefore = spilledPixel[1] - (spilledPixel[0] + spilledPixel[2]) * 0.5;
    expect(greenExcessBefore).toBeGreaterThan(0.3);

    // 中強度 (0.5) と最大強度 (1.0) で段階的に緑超過が減少し、明度は Rec.709 で保たれる
    const halfDespilled = applySpillSuppressionToRgb(spilledPixel, greenKey, 0.5);
    const fullDespilled = applySpillSuppressionToRgb(spilledPixel, greenKey, 1.0);

    const excessHalf = halfDespilled[1] - (halfDespilled[0] + halfDespilled[2]) * 0.5;
    const excessFull = fullDespilled[1] - (fullDespilled[0] + fullDespilled[2]) * 0.5;

    expect(halfDespilled[1]).toBeLessThan(spilledPixel[1]);
    expect(fullDespilled[1]).toBeLessThan(halfDespilled[1]);
    expect(excessHalf).toBeLessThan(greenExcessBefore * 0.55);
    expect(excessFull).toBeCloseTo(0, 5);
    expect(computeRec709Luma(...fullDespilled)).toBeCloseTo(lumaBefore, 3);

    // 緑超過がない赤ピクセルはスピル抑制の影響を受けずに元の色を保持する
    const cleanRed: [number, number, number] = [0.86, 0.16, 0.18];
    expect(applySpillSuppressionToRgb(cleanRed, greenKey, 1.0)).toEqual(cleanRed);

    // ブルーバック時の青スピルも同様に他 2 チャンネル平均へ抑え込まれる
    const blueKey: [number, number, number] = [0, 71 / 255, 187 / 255];
    const blueSpilled: [number, number, number] = [0.45, 0.43, 0.82];
    const blueDespilled = applySpillSuppressionToRgb(blueSpilled, blueKey, 1.0);
    expect(blueDespilled[2]).toBeLessThan(blueSpilled[2]);
    expect(blueDespilled[2] - (blueDespilled[0] + blueDespilled[1]) * 0.5).toBeCloseTo(0, 5);
    expect(computeRec709Luma(...blueDespilled)).toBeCloseTo(computeRec709Luma(...blueSpilled), 3);
  });

  it("シナリオ 3: 黒背景上の白ロゴへ Luma Key 適用 → 黒背景が透過され白ロゴが鮮明に残る", () => {
    // 10x10 黒背景 (8, 8, 8) の中央 4x4 に白ロゴ (250, 250, 250) を配置
    const logoPlate = createFilledImage(10, 10, [8, 8, 8, 255]);
    for (let y = 3; y < 7; y += 1) {
      for (let x = 3; x < 7; x += 1) {
        setPixel(logoPlate, x, y, [250, 250, 250, 255]);
      }
    }

    const blackLumaConfig = applyKeyerPreset(createDefaultKeyerConfig(), "black_luma");
    const result = applyKeyerToImageData(logoPlate, blackLumaConfig, {
      kind: "solid",
      rgba: [20, 110, 220, 255],
    });

    // 黒背景は完全透過 (alpha = 0)、白ロゴは完全不透明 (alpha = 255)
    expect(getPixel(result.keyed, 0, 0)[3]).toBe(0);
    expect(getPixel(result.keyed, 9, 9)[3]).toBe(0);
    expect(getPixel(result.keyed, 5, 5)).toEqual([250, 250, 250, 255]);

    // 青背景へ合成した表示では黒背景部分が青背景になり、白ロゴが上に載る
    expect(getPixel(result.display, 0, 0)).toEqual([20, 110, 220, 255]);
    expect(getPixel(result.display, 5, 5)).toEqual([250, 250, 250, 255]);

    // 白背景抜き (White Luma) では白背景が透過され黒線画が残る
    const lineArt = createFilledImage(6, 6, [250, 250, 250, 255]);
    setPixel(lineArt, 2, 2, [16, 16, 16, 255]);
    const whiteLumaConfig = applyKeyerPreset(createDefaultKeyerConfig(), "white_luma");
    const whiteResult = applyKeyerToImageData(lineArt, whiteLumaConfig);
    expect(getPixel(whiteResult.keyed, 0, 0)[3]).toBe(0);
    expect(getPixel(whiteResult.keyed, 2, 2)[3]).toBe(255);

    // 帯域指定 (Band) では中間明度のみ残り、黒と白の両端が透過される
    const bandPlate = createFilledImage(3, 1, [0, 0, 0, 255]);
    setPixel(bandPlate, 0, 0, [10, 10, 10, 255]);
    setPixel(bandPlate, 1, 0, [130, 130, 130, 255]);
    setPixel(bandPlate, 2, 0, [245, 245, 245, 255]);
    const bandResult = applyKeyerToImageData(bandPlate, {
      ...blackLumaConfig,
      lumaMode: "band",
      lumaLowThreshold: 0.35,
      lumaHighThreshold: 0.65,
      lumaSoftness: 0.05,
    });
    expect(getPixel(bandResult.keyed, 0, 0)[3]).toBe(0);
    expect(getPixel(bandResult.keyed, 1, 0)[3]).toBe(255);
    expect(getPixel(bandResult.keyed, 2, 0)[3]).toBe(0);

    // FFmpeg lumakey フィルタ式生成
    const ffmpegLuma = buildFfmpegKeyerFilter(blackLumaConfig);
    expect(ffmpegLuma).toContain("lumakey=threshold=0.000");
  });

  it("シナリオ 4: ChromaKeyPanel の SSR 描画確認（日本語統一・狭幅レイアウト保護・内部フィルタ非露出）", () => {
    const chromaConfig = applyKeyerPreset(createDefaultKeyerConfig(), "green_screen");
    const chromaHtml = renderToStaticMarkup(
      createElement(ChromaKeyPanel, {
        value: chromaConfig,
      }),
    );

    // パネル骨格・日本語モードタブ・定番 4 プリセット（英語表記残存なし）
    expect(chromaHtml).toContain('data-testid="chroma-key-panel"');
    expect(chromaHtml).toContain("クロマキー / ルマキー");
    expect(chromaHtml).not.toContain("Fusion Studio");
    expect(chromaHtml).toContain('data-keyer-mode="chroma"');
    expect(chromaHtml).toContain('data-keyer-mode="luma"');
    expect(chromaHtml).toContain("クロマキー");
    expect(chromaHtml).toContain("ルマキー");
    expect(chromaHtml).not.toContain("Chroma Key");
    expect(chromaHtml).not.toContain("Luma Key");
    expect(chromaHtml).not.toContain("Green Screen");
    expect(chromaHtml).not.toContain("Blue Screen");
    expect(chromaHtml).not.toContain("Black Luma");
    expect(chromaHtml).not.toContain("White Luma");
    expect(chromaHtml).toContain("グリーンバック");
    expect(chromaHtml).toContain("ブルーバック");
    expect(chromaHtml).toContain("黒背景抜き");
    expect(chromaHtml).toContain("白背景抜き");
    for (const preset of KEYER_PRESETS) {
      expect(chromaHtml).toContain(`data-keyer-preset="${preset.id}"`);
      expect(chromaHtml).toContain(preset.label);
    }

    // キー色ピッカー・スウォッチ・日本語統一スライダー・マット反転
    expect(chromaHtml).toContain('data-testid="keyer-chroma-controls"');
    expect(chromaHtml).toContain('data-testid="keyer-color-picker"');
    expect(chromaHtml).toContain('data-testid="keyer-color-hex-input"');
    for (const swatch of KEY_COLOR_SWATCHES) {
      expect(chromaHtml).toContain(`data-keyer-swatch="${swatch.hex}"`);
    }
    expect(chromaHtml).toContain("色の許容幅");
    expect(chromaHtml).toContain("エッジフェザー");
    expect(chromaHtml).toContain("スピル抑制");
    expect(chromaHtml).toContain("マット収縮・拡張");
    expect(chromaHtml).toContain("境界ぼかし");
    expect(chromaHtml).not.toContain("(Similarity)");
    expect(chromaHtml).not.toContain("(Smoothness)");
    expect(chromaHtml).not.toContain("(Spill Suppression)");
    expect(chromaHtml).not.toContain("(Matte Choke)");
    expect(chromaHtml).not.toContain("(Edge Feather)");
    expect(chromaHtml).toContain('data-testid="keyer-invert-toggle"');

    // ビュー切替（合成 / マット / 診断）・適用前/適用後プレビュー・日本語状態サマリー（内部 FFmpeg 式非露出）
    expect(chromaHtml).toContain('data-testid="keyer-preview-stage"');
    expect(chromaHtml).toContain('data-testid="keyer-preview-canvas"');
    expect(chromaHtml).toContain('data-testid="keyer-preview-before-badge"');
    expect(chromaHtml).toContain('data-testid="keyer-preview-after-badge"');
    expect(chromaHtml).toContain("適用前");
    expect(chromaHtml).toContain("適用後（合成）");
    expect(chromaHtml).toContain('data-keyer-view="composite"');
    expect(chromaHtml).toContain('data-keyer-view="matte"');
    expect(chromaHtml).toContain('data-keyer-view="status"');
    expect(chromaHtml).toContain('data-testid="keyer-matte-stats"');
    expect(chromaHtml).toContain('data-testid="keyer-status-summary"');
    expect(chromaHtml).toContain("クロマキー有効");
    expect(chromaHtml).toContain("#00B140");
    expect(chromaHtml).not.toContain('data-testid="keyer-ffmpeg-filter"');
    expect(chromaHtml).not.toContain("chromakey=color=");

    // ルマキー モード時の SSR 描画
    const lumaConfig = applyKeyerPreset(createDefaultKeyerConfig(), "black_luma");
    const lumaHtml = renderToStaticMarkup(
      createElement(ChromaKeyPanel, {
        value: lumaConfig,
      }),
    );
    expect(lumaHtml).toContain('data-testid="keyer-luma-controls"');
    expect(lumaHtml).toContain('data-luma-mode="black"');
    expect(lumaHtml).toContain('data-luma-mode="white"');
    expect(lumaHtml).toContain('data-luma-mode="band"');
    expect(lumaHtml).toContain("暗部しきい値");
    expect(lumaHtml).not.toContain("(Low Threshold)");
    expect(lumaHtml).toContain("ルマキー有効");
    expect(lumaHtml).not.toContain("lumakey=threshold=");
  });
});
