import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  applyImportedCubeText,
  createDefaultLutGradingState,
  filterLutCatalog,
  LUT_CATEGORY_FILTERS,
  LutBrowserPanel,
} from "../features/color/LutBrowserPanel";
import {
  applyLutToRgbaBuffer,
  computeLutPreviewSwatches,
  getStudioLutById,
  getStudioLutPack,
  parseCubeLut,
  STUDIO_LUT_CATALOG,
  sampleLut3d,
  serializeCubeLut,
} from "../features/color/lutCubeEngine";

/**
 * Valid 2x2x2 Adobe/Iridas `.cube` 3D LUT with TITLE, DOMAIN_MIN/MAX, comments, and blank lines.
 * Maps RGB -> swapped & warmed channels:
 *   outR = r * 0.5 + 0.5
 *   outG = b
 *   outB = g * 0.5
 */
const SAMPLE_VALID_3D_CUBE = `
# Studio test LUT with comments and custom domain
TITLE "Warm Swap 2x2x2"
DOMAIN_MIN 0.0 0.0 0.0
DOMAIN_MAX 1.0 1.0 1.0
LUT_3D_SIZE 2

# b = 0, g = 0
0.500000 0.000000 0.000000
1.000000 0.000000 0.000000
# b = 0, g = 1
0.500000 0.000000 0.500000
1.000000 0.000000 0.500000

# b = 1, g = 0
0.500000 1.000000 0.000000
1.000000 1.000000 0.000000
# b = 1, g = 1
0.500000 1.000000 0.500000
1.000000 1.000000 0.500000
`;

const SAMPLE_VALID_1D_CUBE = `
# Simple 3-step 1D contrast/inversion test LUT
TITLE "Invert 1D"
LUT_1D_SIZE 3
DOMAIN_MIN 0.0 0.0 0.0
DOMAIN_MAX 1.0 1.0 1.0

1.0 1.0 1.0
0.5 0.5 0.5
0.0 0.0 0.0
`;

describe("Issue #164: 3D LUT (.cube) カラーグレーディング基盤 & LUT ブラウザ 利用者シナリオ", () => {
  it("シナリオ 1: 標準 .cube 3D LUT を読み込み、0%・50%・100% 強度で RGBA 画素へ適用すると三線形補間と線形ブレンドが正確に反映され、バイパス時は元画素を完全保持する", () => {
    const parsed = parseCubeLut(SAMPLE_VALID_3D_CUBE, { fileName: "warm-swap.cube" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.lut.title).toBe("Warm Swap 2x2x2");
    expect(parsed.lut.kind).toBe("3d");
    expect(parsed.lut.size).toBe(2);
    expect(parsed.lut.domainMin).toEqual([0, 0, 0]);
    expect(parsed.lut.domainMax).toEqual([1, 1, 1]);
    expect(parsed.lut.data.length).toBe(2 * 2 * 2 * 3);

    // 三線形補間の直接検証: (r=0.4, g=0.6, b=0.8) -> outR = 0.7, outG = 0.8, outB = 0.3
    const [sr, sg, sb] = sampleLut3d(parsed.lut, 0.4, 0.6, 0.8);
    expect(sr).toBeCloseTo(0.7, 5);
    expect(sg).toBeCloseTo(0.8, 5);
    expect(sb).toBeCloseTo(0.3, 5);

    // 2 ピクセルの RGBA バッファ（不透明と半透明を含む）
    // Pixel 0: (51, 153, 204, 255) = (0.2, 0.6, 0.8) -> LUT 100%: (0.6, 0.8, 0.3) = (153, 204, 77)
    // Pixel 1: (0, 255, 0, 128)    = (0.0, 1.0, 0.0) -> LUT 100%: (0.5, 0.0, 0.5) = (128, 0, 128)
    const sourceRgba = new Uint8ClampedArray([51, 153, 204, 255, 0, 255, 0, 128]);
    const originalSnapshot = new Uint8ClampedArray(sourceRgba);

    const at0 = applyLutToRgbaBuffer(sourceRgba, parsed.lut, 0);
    const at50 = applyLutToRgbaBuffer(sourceRgba, parsed.lut, 0.5);
    const at100 = applyLutToRgbaBuffer(sourceRgba, parsed.lut, 1);

    // 元バッファは非破壊で保持される
    expect(sourceRgba).toEqual(originalSnapshot);

    // 0%（バイパス相当）は元画素と完全一致
    expect(Array.from(at0)).toEqual([51, 153, 204, 255, 0, 255, 0, 128]);

    // 100% は三線形補間後の色へ完全変換され、アルファは維持される
    expect(Array.from(at100)).toEqual([153, 204, 77, 255, 128, 0, 128, 128]);

    // 50% は 0% と 100% のちょうど中間値（線形ブレンド）になる
    expect(at50[0]).toBe(Math.round((51 + 153) / 2)); // 102
    expect(at50[1]).toBe(Math.round((153 + 204) / 2)); // 179
    expect(at50[2]).toBe(Math.round((204 + 76.5) / 2)); // 140
    expect(at50[3]).toBe(255);
    expect(at50[4]).toBe(64);
    expect(at50[5]).toBe(128);
    expect(at50[6]).toBe(64);
    expect(at50[7]).toBe(128);

    // 1D .cube LUT も問題なく読み込み・適用できる
    const parsed1d = parseCubeLut(SAMPLE_VALID_1D_CUBE);
    expect(parsed1d.ok).toBe(true);
    if (!parsed1d.ok) return;
    expect(parsed1d.lut.kind).toBe("1d");
    const inverted = applyLutToRgbaBuffer(
      new Uint8ClampedArray([255, 0, 128, 200]),
      parsed1d.lut,
      1,
    );
    expect(inverted[0]).toBe(0);
    expect(inverted[1]).toBe(255);
    expect(inverted[2]).toBe(127);
    expect(inverted[3]).toBe(200);
  });

  it("シナリオ 2: 標準スタジオ LUT 6 種（17x17x17 3D）が視覚的に異なる色変換を持ち、.cube 書き出し→再読み込みで精度を保って往復できる", () => {
    const studioPack = getStudioLutPack();
    expect(studioPack.length).toBe(6);

    const expectedIds = [
      "kodak-2383",
      "teal-orange",
      "fuji-eterna",
      "monochrome-noir",
      "warm-golden",
      "clean-commercial",
    ];
    expect(studioPack.map((lut) => lut.id)).toEqual(expectedIds);

    // 全 6 種が 17x17x17 3D LUT として生成され、色特性が明確に異なる
    const swatchSignatures = new Set<string>();
    for (const lut of studioPack) {
      expect(lut.kind).toBe("3d");
      expect(lut.size).toBe(17);
      expect(lut.data.length).toBe(17 * 17 * 17 * 3);

      const swatches = computeLutPreviewSwatches(lut);
      expect(swatches.length).toBe(6);
      swatchSignatures.add(swatches.map((s) => s.outputHex).join(","));
    }
    expect(swatchSignatures.size).toBe(6);

    // Monochrome Noir は任意の色を完全無彩色（R === G === B）へ変換する
    const noir = getStudioLutById("monochrome-noir");
    expect(noir).not.toBeNull();
    if (!noir) return;
    const [nr, ng, nb] = sampleLut3d(noir, 0.85, 0.32, 0.18);
    expect(nr).toBeCloseTo(ng, 5);
    expect(ng).toBeCloseTo(nb, 5);

    // Cinematic Teal & Orange は暗部をティール（青緑寄り）・明部をオレンジ（暖色寄り）へ分離する
    const tealOrange = getStudioLutById("teal-orange");
    expect(tealOrange).not.toBeNull();
    if (!tealOrange) return;
    const [sr, , sb] = sampleLut3d(tealOrange, 0.2, 0.2, 0.2);
    expect(sb).toBeGreaterThan(sr);
    const [hr, , hb] = sampleLut3d(tealOrange, 0.8, 0.8, 0.8);
    expect(hr).toBeGreaterThan(hb);

    // Kodak 2383 を標準 .cube テキストへ書き出し→再パースして全格子点の一致を検証
    const kodak = getStudioLutById("kodak-2383");
    expect(kodak).not.toBeNull();
    if (!kodak) return;

    const exportedCube = serializeCubeLut(kodak);
    expect(exportedCube).toContain('TITLE "Kodak 2383 Film Print"');
    expect(exportedCube).toContain("LUT_3D_SIZE 17");
    expect(exportedCube).toContain("DOMAIN_MIN 0.000000 0.000000 0.000000");
    expect(exportedCube).toContain("DOMAIN_MAX 1.000000 1.000000 1.000000");

    const reparsed = parseCubeLut(exportedCube, { id: "kodak-2383-roundtrip" });
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) return;

    expect(reparsed.lut.title).toBe(kodak.title);
    expect(reparsed.lut.size).toBe(kodak.size);
    expect(reparsed.lut.data.length).toBe(kodak.data.length);
    for (let i = 0; i < kodak.data.length; i += 1) {
      expect(reparsed.lut.data[i]).toBeCloseTo(kodak.data[i], 5);
    }

    // 実画素への適用結果もオリジナルと完全一致する
    const testPixels = new Uint8ClampedArray([32, 64, 128, 255, 224, 180, 140, 255]);
    const originalOut = applyLutToRgbaBuffer(testPixels, kodak, 0.75);
    const roundTripOut = applyLutToRgbaBuffer(testPixels, reparsed.lut, 0.75);
    expect(Array.from(roundTripOut)).toEqual(Array.from(originalOut));
  });

  it("シナリオ 3: 不正な .cube ファイルを渡すと分かりやすい日本語エラーを返し既存 LUT 選択状態を破壊せず、LUT ブラウザの描画・比較・強度調整・読み込み導線が動作する", () => {
    // 各種異常 .cube の診断チェック（例外を投げずに構造化エラーを返す）
    const emptyRes = parseCubeLut("   \n  ");
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) {
      expect(emptyRes.code).toBe("empty_input");
      expect(emptyRes.message).toContain("空");
    }

    const missingSizeRes = parseCubeLut('TITLE "No Size"\n0.0 0.0 0.0\n');
    expect(missingSizeRes.ok).toBe(false);
    if (!missingSizeRes.ok) {
      expect(missingSizeRes.code).toBe("missing_size");
      expect(missingSizeRes.message).toContain("LUT_3D_SIZE");
    }

    const badCountRes = parseCubeLut("LUT_3D_SIZE 2\n0.0 0.0 0.0\n1.0 1.0 1.0\n");
    expect(badCountRes.ok).toBe(false);
    if (!badCountRes.ok) {
      expect(badCountRes.code).toBe("entry_count_mismatch");
      expect(badCountRes.message).toContain("8 行");
      expect(badCountRes.message).toContain("2 行");
    }

    const nonNumericRes = parseCubeLut("LUT_3D_SIZE 2\n0.0 abc 0.0\n");
    expect(nonNumericRes.ok).toBe(false);
    if (!nonNumericRes.ok) {
      expect(nonNumericRes.code).toBe("invalid_entry");
      expect(nonNumericRes.line).toBe(2);
      expect(nonNumericRes.message).toContain("2行目");
    }

    const outOfRangeSizeRes = parseCubeLut("LUT_3D_SIZE 999\n0.0 0.0 0.0\n");
    expect(outOfRangeSizeRes.ok).toBe(false);
    if (!outOfRangeSizeRes.ok) {
      expect(outOfRangeSizeRes.code).toBe("invalid_size");
      expect(outOfRangeSizeRes.message).toContain("範囲外");
    }

    const badDomainRes = parseCubeLut(
      "LUT_3D_SIZE 2\nDOMAIN_MIN 1.0 0.0 0.0\nDOMAIN_MAX 0.5 1.0 1.0\n" +
        "0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n",
    );
    expect(badDomainRes.ok).toBe(false);
    if (!badDomainRes.ok) {
      expect(badDomainRes.code).toBe("invalid_domain");
      expect(badDomainRes.message).toContain("DOMAIN_MIN");
    }

    // 既存選択状態（Kodak 2383 / 強度 75% / 適用中）に対して破損 .cube を読み込んでも既存状態が壊れない
    const activeState = {
      selectedLutId: "kodak-2383",
      intensity: 0.75,
      bypassed: false,
    };
    const failedImport = applyImportedCubeText(
      "LUT_3D_SIZE 2\n0.1 0.2\n",
      "broken.cube",
      activeState,
      [],
    );
    expect(failedImport.ok).toBe(false);
    expect(failedImport.errorMessage).toContain("2行目");
    expect(failedImport.nextState).toEqual(activeState);
    expect(failedImport.nextCustomLuts).toEqual([]);

    // 正常なカスタム .cube を読み込むとカスタム一覧へ追加され、即時選択・バイパス解除される
    const validImport = applyImportedCubeText(
      SAMPLE_VALID_3D_CUBE,
      "brand-grade.cube",
      { ...activeState, bypassed: true },
      [],
    );
    expect(validImport.ok).toBe(true);
    expect(validImport.errorMessage).toBeNull();
    expect(validImport.importedLut).toBeDefined();
    expect(validImport.nextCustomLuts.length).toBe(1);
    expect(validImport.nextState.selectedLutId).toBe(validImport.importedLut?.id);
    expect(validImport.nextState.intensity).toBe(0.75);
    expect(validImport.nextState.bypassed).toBe(false);

    // カテゴリフィルタが内蔵＋カスタム LUT を正確に絞り込む
    const combinedCatalog = [...validImport.nextCustomLuts, ...getStudioLutPack()];
    expect(filterLutCatalog(combinedCatalog, "all").length).toBe(7);
    expect(filterLutCatalog(combinedCatalog, "film").length).toBe(2);
    expect(filterLutCatalog(combinedCatalog, "custom").length).toBe(1);
    expect(createDefaultLutGradingState()).toEqual({
      selectedLutId: null,
      intensity: 1,
      bypassed: false,
    });

    // LutBrowserPanel の SSR 描画確認（適用中モード）
    const activeHtml = renderToStaticMarkup(
      createElement(LutBrowserPanel, {
        selectedLutId: "kodak-2383",
        intensity: 0.8,
        bypassed: false,
        customLuts: validImport.nextCustomLuts,
        onChange: () => {},
      }),
    );

    expect(activeHtml).toContain('data-testid="lut-browser-panel"');
    expect(activeHtml).toContain("カラー LUT");
    expect(activeHtml).toContain('data-testid="lut-bypass-toggle"');
    expect(activeHtml).toContain("適用中");
    expect(activeHtml).toContain('data-testid="lut-reset-button"');
    expect(activeHtml).toContain('data-testid="lut-preview-canvas"');
    expect(activeHtml).toContain("適用後 80%");
    expect(activeHtml).toContain('data-testid="lut-intensity-control"');
    expect(activeHtml).toContain("適用強度");
    expect(activeHtml).toContain('data-testid="lut-import-button"');
    expect(activeHtml).toContain(".cube 読み込み");
    expect(activeHtml).toContain('data-testid="lut-export-button"');

    // カテゴリタブと全 6 標準プリセット + 読み込み済みカスタム LUT カードが描画される
    for (const category of LUT_CATEGORY_FILTERS) {
      expect(activeHtml).toContain(`data-lut-category="${category.id}"`);
    }
    for (const meta of STUDIO_LUT_CATALOG) {
      expect(activeHtml).toContain(`data-lut-card="${meta.id}"`);
      expect(activeHtml).toContain(`data-lut-swatches="${meta.id}"`);
      expect(activeHtml).toContain(meta.label);
    }
    expect(activeHtml).toContain("Warm Swap 2x2x2");

    // バイパス（Before/After 比較）状態の SSR 描画確認
    const bypassedHtml = renderToStaticMarkup(
      createElement(LutBrowserPanel, {
        selectedLutId: "kodak-2383",
        intensity: 0.8,
        bypassed: true,
        customLuts: validImport.nextCustomLuts,
        onChange: () => {},
      }),
    );
    expect(bypassedHtml).toContain("バイパス中");
  });
});
