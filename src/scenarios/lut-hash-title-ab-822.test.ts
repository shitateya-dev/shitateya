import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { LutBrowserPanel } from "../features/color/LutBrowserPanel";
import {
  parseCubeLut,
  serializeCubeLut,
  stripCubeLineComment,
} from "../features/color/lutCubeEngine";
import {
  areLutSelectionsEqual,
  clearLutSelectionClipboard,
  copyLutSelectionToClipboard,
  countLutSelectionDiff,
  readLutSelectionFromClipboard,
} from "../features/color/lutSelectionClipboardStore";

const CUBE_2X2_BODY = `
LUT_3D_SIZE 2
0.0 0.0 0.0
1.0 0.0 0.0
0.0 1.0 0.0
1.0 1.0 0.0
0.0 0.0 1.0
1.0 0.0 1.0
0.0 1.0 1.0
1.0 1.0 1.0
`;

describe("Issue #822: カラー LUT の # タイトル保持・視認性改善・コピー貼付・2案比較シナリオ", () => {
  afterEach(() => {
    clearLutSelectionClipboard();
  });

  it("シナリオ 1: 引用符内の # を保持し、引用符外の # コメントのみ除去して往復保存できる", () => {
    expect(stripCubeLineComment('TITLE "Show #01 - Warm" # tail comment')).toBe(
      'TITLE "Show #01 - Warm" ',
    );
    expect(stripCubeLineComment("TITLE 'Reel #3 Neutral' # single")).toBe(
      "TITLE 'Reel #3 Neutral' ",
    );
    expect(stripCubeLineComment("# full comment line")).toBe("");
    expect(stripCubeLineComment("0.1 0.2 0.3 # data note")).toBe("0.1 0.2 0.3 ");

    // ダブルクォート内 # + 末尾コメント
    const parsedDouble = parseCubeLut(
      `# header comment\nTITLE "Show #01 - Warm #2" # trailing comment\n${CUBE_2X2_BODY}`,
    );
    expect(parsedDouble.ok).toBe(true);
    if (!parsedDouble.ok) return;
    expect(parsedDouble.lut.title).toBe("Show #01 - Warm #2");

    // 書き出し → 再読み込みで # を含むタイトルが欠落なく往復する
    const roundTripped = parseCubeLut(serializeCubeLut(parsedDouble.lut));
    expect(roundTripped.ok).toBe(true);
    if (!roundTripped.ok) return;
    expect(roundTripped.lut.title).toBe("Show #01 - Warm #2");

    // シングルクォート内 # とエスケープ引用符
    const parsedSingle = parseCubeLut(`TITLE 'Ep #4 \\'Final\\' Cut' # ignore\n${CUBE_2X2_BODY}`);
    expect(parsedSingle.ok).toBe(true);
    if (!parsedSingle.ok) return;
    expect(parsedSingle.lut.title).toBe("Ep #4 'Final' Cut");

    // 未閉じ引用符でも例外を投げず安全に解釈する
    const parsedUnclosed = parseCubeLut(`TITLE "Unclosed #01\n${CUBE_2X2_BODY}`);
    expect(parsedUnclosed.ok).toBe(true);
    if (!parsedUnclosed.ok) return;
    expect(parsedUnclosed.lut.title).toContain("#01");
  });

  it("シナリオ 2: 全文字10px以上・透過無効表示と直書き半透明背景ゼロ・操作バー描画を確認する", () => {
    const html = renderToStaticMarkup(
      createElement(LutBrowserPanel, {
        selectedLutId: "kodak-2383",
        intensity: 0.8,
        bypassed: false,
        disabled: true,
        importError: "形式エラー",
        onChange: () => {},
      }),
    );

    expect(html).not.toContain("text-[9px]");
    expect(html).not.toContain("text-[8px]");
    expect(html).not.toContain("disabled:opacity-40");
    expect(html).not.toContain("opacity-60");
    expect(html).not.toContain("rgba(63,185,122");
    expect(html).not.toContain("rgba(224,90,90");
    expect(html).toContain("bg-[var(--select-bg-disabled)]");
    expect(html).toContain("bg-[var(--btn-danger-bg)]");
    expect(html).toContain('data-testid="lut-quick-ops-bar"');
    expect(html).toContain('data-testid="lut-selection-copy-btn"');
    expect(html).toContain('data-testid="lut-selection-paste-btn"');
    expect(html).toContain('data-testid="lut-ab-capture-a-btn"');
    expect(html).toContain('data-testid="lut-ab-toggle-btn"');
  });

  it("シナリオ 3: LUT・適用強度・バイパス状態のディープコピー貼付と差分件数算出が正確に動作する", () => {
    const stateA = { selectedLutId: "kodak-2383", intensity: 0.85, bypassed: false };
    const copied = copyLutSelectionToClipboard({ ...stateA, intensity: 1.4 });
    expect(copied.intensity).toBe(1);

    const readBack = readLutSelectionFromClipboard();
    expect(readBack).toEqual({ selectedLutId: "kodak-2383", intensity: 1, bypassed: false });

    const stateB = { selectedLutId: "teal-orange", intensity: 0.45, bypassed: true };
    expect(areLutSelectionsEqual(stateA, stateA)).toBe(true);
    expect(countLutSelectionDiff(stateA, stateB)).toBe(3);
    expect(countLutSelectionDiff(stateA, { ...stateA, intensity: 0.5 })).toBe(1);
    expect(countLutSelectionDiff(stateA, { ...stateA, bypassed: true })).toBe(1);
  });
});
