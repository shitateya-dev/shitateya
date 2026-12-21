import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  analyzeVideoScopes,
  angularDistanceDeg,
  applyColorGradeToRgba,
  computeLumaWaveform,
  computeRgbParade,
  computeVectorscope,
  generateGradedSampleFrame,
  IRE_GRID_TICKS,
  VECTORSCOPE_SKIN_TONE_ANGLE_DEG,
  VECTORSCOPE_TARGETS,
} from "../features/scopes/scopeMath";
import {
  VIDEO_SCOPE_MODE_OPTIONS,
  type VideoScopeMode,
  VideoScopesPanel,
} from "../features/scopes/VideoScopesPanel";

function createSolidRgbaFrame(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): { data: Uint8ClampedArray; width: number; height: number } {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const o = i * 4;
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = a;
  }
  return { data, width, height };
}

describe("DaVinci カラーページ級映像計器 (Waveform / RGB Parade / Vectorscope) 利用者シナリオ (Issue #118)", () => {
  it("シナリオ 1: 暗い画像 vs 明るい画像で Luma Waveform の平均 IRE と白飛び・黒つぶれ警告が的確に変化する", () => {
    const darkFrame = createSolidRgbaFrame(64, 36, 18, 18, 18);
    const midFrame = createSolidRgbaFrame(64, 36, 128, 128, 128);
    const brightClipFrame = createSolidRgbaFrame(64, 36, 255, 254, 255);

    const darkWfm = computeLumaWaveform(darkFrame.data, darkFrame.width, darkFrame.height, {
      columns: 96,
      rows: 64,
    });
    const midWfm = computeLumaWaveform(midFrame.data, midFrame.width, midFrame.height, {
      columns: 96,
      rows: 64,
    });
    const brightWfm = computeLumaWaveform(
      brightClipFrame.data,
      brightClipFrame.width,
      brightClipFrame.height,
      { columns: 96, rows: 64 },
    );

    // 水平列数は 64〜128 の仕様範囲内（クランプも検証）
    expect(darkWfm.columns).toBe(96);
    expect(computeLumaWaveform(midFrame.data, 64, 36, { columns: 10 }).columns).toBe(64);
    expect(computeLumaWaveform(midFrame.data, 64, 36, { columns: 400 }).columns).toBe(128);

    // 暗い画像 → 中間調 → 白飛び画像にかけて平均 IRE が明確に上昇
    expect(darkWfm.avgIre).toBeLessThan(10);
    expect(midWfm.avgIre).toBeGreaterThan(45);
    expect(midWfm.avgIre).toBeLessThan(55);
    expect(brightWfm.avgIre).toBeGreaterThan(99);
    expect(brightWfm.avgIre).toBeGreaterThan(darkWfm.avgIre + 85);

    // 白飛び警告は明るいクリップ画像でのみ発火し、暗い画像や中間調では発火しない
    expect(darkWfm.highlightClipped).toBe(false);
    expect(midWfm.highlightClipped).toBe(false);
    expect(brightWfm.highlightClipped).toBe(true);
    expect(brightWfm.highlightClipRatio).toBeGreaterThan(0.95);

    // 黒つぶれ画像ではシャドウクリップ警告が発火
    const crushedBlack = createSolidRgbaFrame(64, 36, 1, 1, 1);
    const blackWfm = computeLumaWaveform(
      crushedBlack.data,
      crushedBlack.width,
      crushedBlack.height,
    );
    expect(blackWfm.shadowClipped).toBe(true);
    expect(blackWfm.shadowClipRatio).toBeGreaterThan(0.95);

    // 露出パラメータからリアルタイム合成したフレームでも露出上昇で IRE・白飛び率が追従する
    const underExposed = generateGradedSampleFrame({ exposure: -1.4 });
    const overExposed = generateGradedSampleFrame({ exposure: 1.6 });
    const underWfm = computeLumaWaveform(
      underExposed.data,
      underExposed.width,
      underExposed.height,
    );
    const overWfm = computeLumaWaveform(overExposed.data, overExposed.width, overExposed.height);
    expect(overWfm.avgIre).toBeGreaterThan(underWfm.avgIre + 40);
    expect(overWfm.highlightClipped).toBe(true);
    expect(underWfm.highlightClipped).toBe(false);
  });

  it("シナリオ 2: 赤かぶり画像 vs 青かぶり画像で RGB Parade の R/B チャンネル平均と色被り指標が的確に偏る", () => {
    const redCastFrame = createSolidRgbaFrame(64, 36, 214, 118, 92);
    const blueCastFrame = createSolidRgbaFrame(64, 36, 86, 122, 224);
    const neutralGrayFrame = createSolidRgbaFrame(64, 36, 130, 130, 130);

    const redParade = computeRgbParade(redCastFrame.data, redCastFrame.width, redCastFrame.height);
    const blueParade = computeRgbParade(
      blueCastFrame.data,
      blueCastFrame.width,
      blueCastFrame.height,
    );
    const grayParade = computeRgbParade(
      neutralGrayFrame.data,
      neutralGrayFrame.width,
      neutralGrayFrame.height,
    );

    // 赤かぶり画像：R 平均が B 平均を大きく上回り、redBlueBalance > 0・dominantCast === "red"
    expect(redParade.r.avgIre).toBeGreaterThan(redParade.b.avgIre + 40);
    expect(redParade.redBlueBalance).toBeGreaterThan(40);
    expect(redParade.dominantCast).toBe("red");

    // 青かぶり画像：B 平均が R 平均を大きく上回り、redBlueBalance < 0・dominantCast === "blue"
    expect(blueParade.b.avgIre).toBeGreaterThan(blueParade.r.avgIre + 40);
    expect(blueParade.redBlueBalance).toBeLessThan(-40);
    expect(blueParade.dominantCast).toBe("blue");

    // 中立グレー：RGB 3 チャンネル平均が一致し、偏りスコアはほぼ 0
    expect(grayParade.imbalanceScore).toBeLessThan(0.1);
    expect(grayParade.dominantCast).toBe("neutral");

    // 色温度パラメータの調整（寒色 vs 暖色）が合成フレームの RGB Parade へ即座に反映される
    const coolGrade = generateGradedSampleFrame({ temperature: -0.7 });
    const warmGrade = generateGradedSampleFrame({ temperature: 0.7 });
    const coolParade = computeRgbParade(coolGrade.data, coolGrade.width, coolGrade.height);
    const warmParade = computeRgbParade(warmGrade.data, warmGrade.width, warmGrade.height);
    expect(warmParade.redBlueBalance).toBeGreaterThan(coolParade.redBlueBalance + 25);
    expect(warmParade.r.avgIre).toBeGreaterThan(coolParade.r.avgIre);
    expect(coolParade.b.avgIre).toBeGreaterThan(warmParade.b.avgIre);
  });

  it("シナリオ 3: 肌色ピクセルと純赤ピクセルを Vectorscope で計測し、肌色が I-Line (123°) 近くへ分布し彩度変更でベクトル半径が伸縮する", () => {
    // 6 原色 75% ターゲット [R, Mg, B, Cy, G, Yl] が Rec.709 座標に正しく配置されている
    expect(VECTORSCOPE_TARGETS.map((t) => t.id)).toEqual(["R", "Mg", "B", "Cy", "G", "Yl"]);
    expect(VECTORSCOPE_SKIN_TONE_ANGLE_DEG).toBe(123);

    const redTarget = VECTORSCOPE_TARGETS.find((t) => t.id === "R");
    const yellowTarget = VECTORSCOPE_TARGETS.find((t) => t.id === "Yl");
    expect(redTarget).toBeDefined();
    expect(yellowTarget).toBeDefined();
    // 肌色 I-Line (123°) は Red (約103°) と Yellow (約175°) の間に位置する
    expect(VECTORSCOPE_SKIN_TONE_ANGLE_DEG).toBeGreaterThan(redTarget?.angleDeg ?? 0);
    expect(VECTORSCOPE_SKIN_TONE_ANGLE_DEG).toBeLessThan(yellowTarget?.angleDeg ?? 360);

    // 自然な肌色ピクセル vs 純赤ピクセル
    const skinFrame = createSolidRgbaFrame(48, 48, 206, 142, 112);
    const pureRedFrame = createSolidRgbaFrame(48, 48, 255, 0, 0);

    const skinVec = computeVectorscope(skinFrame.data, skinFrame.width, skinFrame.height);
    const redVec = computeVectorscope(pureRedFrame.data, pureRedFrame.width, pureRedFrame.height);

    // 肌色は I-Line (123°) に極めて近く分布し、一致度が高く・角度誤差が小さい
    expect(angularDistanceDeg(skinVec.meanAngleDeg, VECTORSCOPE_SKIN_TONE_ANGLE_DEG)).toBeLessThan(
      5,
    );
    expect(skinVec.skinToneAlignment).toBeGreaterThan(85);
    expect(skinVec.skinTonePixelRatio).toBeGreaterThan(0.95);

    // 純赤ピクセルは Red 軸 (約103°) にあり、I-Line から約 20° 離れているため一致度が大きく低下
    expect(angularDistanceDeg(redVec.meanAngleDeg, redTarget?.angleDeg ?? 103)).toBeLessThan(2);
    expect(redVec.skinToneAngularErrorDeg).toBeGreaterThan(15);
    expect(redVec.skinToneAlignment).toBeLessThan(30);
    expect(skinVec.skinToneAlignment).toBeGreaterThan(redVec.skinToneAlignment + 55);

    // 彩度変更（-0.6 低彩度 / 0 標準 / +0.7 高彩度 / -1.0 完全モノクロ）でベクトル半径が単調に伸縮
    const monoRgba = applyColorGradeToRgba(skinFrame.data, skinFrame.width, skinFrame.height, {
      saturation: -1.0,
    });
    const desatRgba = applyColorGradeToRgba(skinFrame.data, skinFrame.width, skinFrame.height, {
      saturation: -0.55,
    });
    const vividRgba = applyColorGradeToRgba(skinFrame.data, skinFrame.width, skinFrame.height, {
      saturation: 0.7,
    });

    const monoVec = computeVectorscope(monoRgba, skinFrame.width, skinFrame.height);
    const desatVec = computeVectorscope(desatRgba, skinFrame.width, skinFrame.height);
    const vividVec = computeVectorscope(vividRgba, skinFrame.width, skinFrame.height);

    expect(monoVec.meanRadius).toBeLessThan(0.01);
    expect(desatVec.meanRadius).toBeGreaterThan(monoVec.meanRadius);
    expect(skinVec.meanRadius).toBeGreaterThan(desatVec.meanRadius);
    expect(vividVec.meanRadius).toBeGreaterThan(skinVec.meanRadius);
    expect(vividVec.maxSaturation).toBeGreaterThan(desatVec.maxSaturation);

    // 彩度を変えても肌色の色相角度（I-Line 付近）は維持される
    expect(angularDistanceDeg(vividVec.meanAngleDeg, VECTORSCOPE_SKIN_TONE_ANGLE_DEG)).toBeLessThan(
      6,
    );
  });

  it("シナリオ 4: VideoScopesPanel の全 4 モード (4-Up / Waveform / RGB Parade / Vectorscope) の SSR 描画とテレメトリ反映確認", () => {
    const sampleFrame = generateGradedSampleFrame({
      exposure: 0.1,
      saturation: 0.15,
      temperature: 0.05,
    });
    const precomputed = analyzeVideoScopes(sampleFrame.data, sampleFrame.width, sampleFrame.height);

    // 1. 4-Up 並置モード（初期モード）: 4 計器すべて・IRE 目盛・安全域・75% ターゲット・I-Line・テレメトリ・ゲインスライダーが出力される
    const quadHtml = renderToStaticMarkup(
      createElement(VideoScopesPanel, {
        analysis: precomputed,
        initialMode: "quad",
        targetLabel: "Timeline V1",
      }),
    );
    expect(quadHtml).toContain('data-testid="video-scopes-panel"');
    expect(quadHtml).toContain('data-scope-active-mode="quad"');
    expect(quadHtml).toContain('data-testid="scope-quad-grid"');
    expect(quadHtml).toContain('data-testid="scope-waveform-svg"');
    expect(quadHtml).toContain('data-testid="scope-parade-svg"');
    expect(quadHtml).toContain('data-testid="scope-vectorscope-svg"');
    expect(quadHtml).toContain('data-testid="scope-histogram-svg"');
    expect(quadHtml).toContain('data-testid="waveform-safe-guides"');
    expect(quadHtml).toContain('data-testid="parade-safe-guides"');
    expect(quadHtml).toContain('data-testid="vectorscope-skin-tone-line"');
    expect(quadHtml).toContain("I-LINE 123°");
    expect(quadHtml).toContain('data-testid="scope-telemetry-bar"');
    expect(quadHtml).toContain('data-testid="telemetry-avg-ire"');
    expect(quadHtml).toContain('data-testid="telemetry-peak-ire"');
    expect(quadHtml).toContain('data-testid="telemetry-shadow-ire"');
    expect(quadHtml).toContain('data-testid="telemetry-clipping-status"');
    expect(quadHtml).toContain('data-testid="telemetry-skin-alignment"');
    expect(quadHtml).toContain('data-testid="scope-gain-slider"');
    expect(quadHtml).toContain("Timeline V1");

    for (const opt of VIDEO_SCOPE_MODE_OPTIONS) {
      expect(quadHtml).toContain(`data-scope-mode="${opt.id}"`);
    }
    for (const ire of IRE_GRID_TICKS) {
      expect(quadHtml).toContain(`data-ire-tick="${ire}"`);
    }
    for (const target of VECTORSCOPE_TARGETS) {
      expect(quadHtml).toContain(`data-vectorscope-target="${target.id}"`);
    }

    // 2. 個別 3 モード（waveform / parade / vectorscope）の SSR 描画切替確認
    const singleModeAssertions: readonly {
      mode: VideoScopeMode;
      expectedTestId: string;
      absentTestId: string;
    }[] = [
      {
        mode: "waveform",
        expectedTestId: "scope-waveform-svg",
        absentTestId: "scope-vectorscope-svg",
      },
      {
        mode: "parade",
        expectedTestId: "scope-parade-svg",
        absentTestId: "scope-waveform-svg",
      },
      {
        mode: "vectorscope",
        expectedTestId: "scope-vectorscope-svg",
        absentTestId: "scope-parade-svg",
      },
    ];

    for (const check of singleModeAssertions) {
      const html = renderToStaticMarkup(
        createElement(VideoScopesPanel, {
          frame: sampleFrame,
          initialMode: check.mode,
          initialGain: 2.0,
        }),
      );
      expect(html).toContain(`data-scope-active-mode="${check.mode}"`);
      expect(html).toContain(`data-testid="${check.expectedTestId}"`);
      expect(html).not.toContain(`data-testid="${check.absentTestId}"`);
      expect(html).toContain("2.0x");
    }

    // 3. 白飛び発生時の色補正パラメータ連携（frame 未指定でも colorGrade から即座に警告表示）
    const clippedHtml = renderToStaticMarkup(
      createElement(VideoScopesPanel, {
        colorGrade: { exposure: 1.8, saturation: 0.2, temperature: 0.1 },
        initialMode: "waveform",
      }),
    );
    expect(clippedHtml).toContain('data-highlight-clipped="true"');
    expect(clippedHtml).toContain("白飛び警告");
  });
});
