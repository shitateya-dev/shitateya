import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BUILTIN_COLOR_PALETTES,
  exportPaletteToCss,
  exportPaletteToGpl,
  exportPaletteToJson,
  filterAndSortSwatches,
  parseCssPaletteInput,
  parseExternalPalette,
  parseGplPaletteInput,
  parseHexPaletteInput,
  parseJsonPaletteInput,
  strictNormalizeHex,
} from "../features/photo/colorSwatchesEngine";
import {
  colorSwatchesActions,
  getColorSwatchesState,
  PHOTO_COLOR_SWATCHES_STORAGE_KEY,
} from "../features/photo/colorSwatchesStore";
import { GradientPatternPanel } from "../features/photo/GradientPatternPanel";
import {
  applyCustomGradientPreset,
  createDefaultLayerGradientPatternConfig,
  exportCustomGradientsJson,
  GRADIENT_FILL_PRESETS,
  importCustomGradientsJson,
  removeCustomGradientPresetById,
  validateAndCreateCustomGradientPreset,
} from "../features/photo/gradientPatternEngine";
import {
  gradientPatternActions,
  PHOTO_GRADIENT_PATTERN_STORAGE_KEY,
} from "../features/photo/gradientPatternStore";

const ROOT = path.resolve(__dirname, "../..");

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

let prevStorageDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  prevStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    value: createMemoryStorage(),
    configurable: true,
  });
  colorSwatchesActions.resetStore({ clearStorage: true });
  gradientPatternActions.resetStore({ clearStorage: true });
});

afterEach(() => {
  colorSwatchesActions.resetStore({ clearStorage: true });
  gradientPatternActions.resetStore({ clearStorage: true });
  if (prevStorageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", prevStorageDescriptor);
  }
});

describe("Issue #671: カラースウォッチ検索・外部パレット交換・カスタムグラデーション管理シナリオ", () => {
  it("シナリオ 1: 検索・並び替え（登録順/色相/明るさ/名前）・お気に入り固定・永続化・破損データ復旧が成立する", () => {
    const sample = [
      { name: "朱色", hex: "#C83E2B" },
      { name: "藍色", hex: "#1E3A5F" },
      { name: "和紙生成", hex: "#F6F1E7" },
      { name: "墨色", hex: "#231F20" },
      { name: "抹茶色", hex: "#5B7A4A" },
    ];

    // 色名検索・HEX 検索（大文字小文字・#有無・前後空白無視）
    expect(
      filterAndSortSwatches(sample, { query: "  藍  ", sortBy: "registered" }).map((x) => x.name),
    ).toEqual(["藍色"]);
    expect(
      filterAndSortSwatches(sample, { query: "c83e", sortBy: "registered" }).map((x) => x.name),
    ).toEqual(["朱色"]);
    expect(filterAndSortSwatches(sample, { query: "存在しない色", sortBy: "registered" })).toEqual(
      [],
    );

    // 並び替え：明るさ順（明るい順）・名前順・色相順（無彩色は末尾）
    const byLum = filterAndSortSwatches(sample, { query: "", sortBy: "luminance" }).map(
      (x) => x.name,
    );
    expect(byLum[0]).toBe("和紙生成");
    expect(byLum[byLum.length - 1]).toBe("墨色");

    const byHue = filterAndSortSwatches(sample, { query: "", sortBy: "hue" }).map((x) => x.name);
    expect(byHue[0]).toBe("朱色");
    expect(byHue[byHue.length - 1]).toBe("墨色");

    const byName = filterAndSortSwatches(sample, { query: "", sortBy: "name" }).map((x) => x.name);
    expect(byName).toHaveLength(5);

    // お気に入り先頭優先＋お気に入りのみ絞り込み
    colorSwatchesActions.toggleFavoriteHex("#1e3a5f");
    colorSwatchesActions.setSortOrder("luminance");
    colorSwatchesActions.setFavoritesOnly(true);
    const favSet = new Set(getColorSwatchesState().favoriteHexes);
    expect(favSet.has("#1E3A5F")).toBe(true);

    const favFirst = filterAndSortSwatches(sample, {
      query: "",
      sortBy: "luminance",
      favoriteHexSet: favSet,
      favoritesOnly: false,
    });
    expect(favFirst[0].hex).toBe("#1E3A5F");

    const onlyFav = filterAndSortSwatches(sample, {
      query: "",
      sortBy: "luminance",
      favoriteHexSet: favSet,
      favoritesOnly: true,
    });
    expect(onlyFav.map((x) => x.hex)).toEqual(["#1E3A5F"]);

    // ストレージ再読込で復元される
    colorSwatchesActions.hydrateFromStorage();
    const restored = getColorSwatchesState();
    expect(restored.favoriteHexes).toEqual(["#1E3A5F"]);
    expect(restored.sortOrder).toBe("luminance");
    expect(restored.favoritesOnly).toBe(true);

    // 破損 JSON からの安全復旧
    globalThis.localStorage.setItem(PHOTO_COLOR_SWATCHES_STORAGE_KEY, "{broken-json");
    colorSwatchesActions.hydrateFromStorage();
    const recovered = getColorSwatchesState();
    expect(recovered.favoriteHexes).toEqual([]);
    expect(recovered.sortOrder).toBe("registered");
    expect(recovered.favoritesOnly).toBe(false);
  });

  it("シナリオ 2: 複数 HEX・CSS 変数・JSON・GIMP .gpl の双方向交換と異常入力ガード・往復一致が成立する", () => {
    // 3桁 HEX -> 6桁正規化 & 大文字小文字非区別重複検出
    expect(strictNormalizeHex("#f0a")).toBe("#FF00AA");
    expect(strictNormalizeHex("invalid")).toBeNull();

    const hexParsed = parseHexPaletteInput("#f0a, #FF00AA, not-a-color\nメイン青: #1e3a5f\n#xyz");
    expect(hexParsed.ok).toBe(true);
    expect(hexParsed.entries.map((e) => e.hex)).toEqual(["#FF00AA", "#1E3A5F"]);
    expect(hexParsed.entries[1].name).toBe("メイン青");
    expect(hexParsed.duplicateInInputCount).toBe(1);
    expect(hexParsed.invalidCount).toBe(2);

    // 外部パレット往復一致（日本語色名を含む CSS 変数 / JSON / GIMP .gpl）
    const sourcePalette = BUILTIN_COLOR_PALETTES[2].swatches; // 和モダン配色

    const cssText = exportPaletteToCss(sourcePalette);
    expect(cssText).not.toMatch(/brand_/);
    const cssParsed = parseCssPaletteInput(cssText);
    expect(cssParsed.ok).toBe(true);
    expect(cssParsed.entries).toEqual(
      sourcePalette.map((s) => ({ hex: s.hex.toUpperCase(), name: s.name })),
    );

    const jsonText = exportPaletteToJson(sourcePalette, "和モダン配色");
    expect(jsonText).not.toMatch(/brand_/);
    const jsonParsed = parseJsonPaletteInput(jsonText);
    expect(jsonParsed.ok).toBe(true);
    expect(jsonParsed.entries).toEqual(
      sourcePalette.map((s) => ({ hex: s.hex.toUpperCase(), name: s.name })),
    );

    const gplText = exportPaletteToGpl(sourcePalette, "和モダン配色");
    expect(gplText).toContain("GIMP Palette");
    expect(gplText).not.toMatch(/brand_/);
    const gplParsed = parseGplPaletteInput(gplText);
    expect(gplParsed.ok).toBe(true);
    expect(gplParsed.entries).toEqual(
      sourcePalette.map((s) => ({ hex: s.hex.toUpperCase(), name: s.name })),
    );

    // .gpl 範囲外 RGB 値（<0 や >255）と不正行を拒否する負の検証
    const badGpl = [
      "GIMP Palette",
      "Name: Bad Test",
      "Columns: 4",
      "#",
      "256 0 0 範囲外赤",
      "-1 100 100 負の値",
      "10 20 30 正常色",
      "not rgb values",
    ].join("\n");
    const badGplParsed = parseGplPaletteInput(badGpl);
    expect(badGplParsed.ok).toBe(true);
    expect(badGplParsed.entries).toEqual([{ hex: "#0A141E", name: "正常色" }]);
    expect(badGplParsed.invalidCount).toBe(3);

    // 壊れた JSON / 空入力は既存ストアを壊さない
    const beforeImport = colorSwatchesActions.importCustomSwatches(jsonParsed.entries);
    expect(beforeImport.addedCount).toBe(sourcePalette.length);
    const dupImport = colorSwatchesActions.importCustomSwatches(cssParsed.entries);
    expect(dupImport.addedCount).toBe(0);
    expect(dupImport.skippedDuplicateCount).toBe(sourcePalette.length);

    expect(parseExternalPalette("", "auto").ok).toBe(false);
    expect(parseExternalPalette("{broken", "json").ok).toBe(false);
    expect(parseExternalPalette("no valid colors here", "hex").ok).toBe(false);
    expect(getColorSwatchesState().customSwatches).toHaveLength(sourcePalette.length);
  });

  it("シナリオ 3: カスタムグラデーションの保存・適用・削除・永続化・JSON 共有・既定保護が成立する", () => {
    const customConfig = createDefaultLayerGradientPatternConfig();
    const spec = {
      ...customConfig.gradient,
      enabled: true,
      kind: "radial" as const,
      angleDeg: 75,
      scalePercent: 140,
      opacity: 0.9,
      reverse: true,
      stops: [
        { offset: 0, color: "#123456", opacity: 1 },
        { offset: 0.5, color: "#abcdef", opacity: 0.8 },
        { offset: 1, color: "#654321", opacity: 1 },
      ],
    };

    // 空名・定番プリセット名は拒否
    expect(validateAndCreateCustomGradientPreset("   ", spec, []).ok).toBe(false);
    expect(validateAndCreateCustomGradientPreset(GRADIENT_FILL_PRESETS[0].label, spec, []).ok).toBe(
      false,
    );

    // 正常保存
    const saved = gradientPatternActions.saveCustomGradientPreset("夕暮れブランド帯", spec);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    // 重複名（前後空白・大文字小文字無視）を拒否
    const dup = gradientPatternActions.saveCustomGradientPreset(" 夕暮れブランド帯 ", spec);
    expect(dup.ok).toBe(false);

    // 適用時に全項目が一致復元される
    const applied = applyCustomGradientPreset(saved.preset, customConfig);
    expect(applied.activeTab).toBe("gradient");
    expect(applied.gradient.enabled).toBe(true);
    expect(applied.gradient.kind).toBe("radial");
    expect(applied.gradient.angleDeg).toBe(75);
    expect(applied.gradient.scalePercent).toBe(140);
    expect(applied.gradient.reverse).toBe(true);
    expect(applied.gradient.stops).toEqual(spec.stops);

    // 既定プリセット ID を削除しようとしてもカスタム以外に影響しない
    const untouched = removeCustomGradientPresetById([saved.preset], GRADIENT_FILL_PRESETS[0].id);
    expect(untouched).toHaveLength(1);

    // JSON 書き出し（内部 ID 非露出）
    const exportedJson = exportCustomGradientsJson([saved.preset]);
    expect(exportedJson).not.toContain("grad_custom_");
    expect(exportedJson).toContain("夕暮れブランド帯");

    // 破損 JSON 読み込みでは既存を壊さない
    const badImport = gradientPatternActions.importCustomGradientPresets("{broken");
    expect(badImport.ok).toBe(false);

    // 削除→同じ JSON を読み込み復元＋重複スキップ確認
    gradientPatternActions.deleteCustomGradientPreset(saved.preset.id);
    const reImported = gradientPatternActions.importCustomGradientPresets(exportedJson);
    expect(reImported.ok).toBe(true);
    if (!reImported.ok) return;
    expect(reImported.addedCount).toBe(1);
    expect(reImported.skippedDuplicateCount).toBe(0);

    const dupImport = importCustomGradientsJson(exportedJson, [saved.preset]);
    expect(dupImport.ok).toBe(true);
    if (!dupImport.ok) return;
    expect(dupImport.addedCount).toBe(0);
    expect(dupImport.skippedDuplicateCount).toBe(1);

    // 永続化復元と破損 JSON 復旧
    gradientPatternActions.hydrateFromStorage();
    globalThis.localStorage.setItem(PHOTO_GRADIENT_PATTERN_STORAGE_KEY, "{broken-json");
    gradientPatternActions.hydrateFromStorage();
    const html = renderToStaticMarkup(
      createElement(GradientPatternPanel, {
        config: createDefaultLayerGradientPatternConfig(),
        onChange: () => {},
      }),
    );
    expect(html).not.toContain("grad_custom_");
    expect(html).toContain("カスタムプリセット");
  });

  it("シナリオ 4: 追加 UI に固定色 hex / Tailwind パレット直書きと内部 ID 露出がない", () => {
    const swatchesSrc = fs.readFileSync(
      path.join(ROOT, "src/features/photo/ColorSwatchesPanel.tsx"),
      "utf-8",
    );
    const gradientSrc = fs.readFileSync(
      path.join(ROOT, "src/features/photo/GradientPatternPanel.tsx"),
      "utf-8",
    );
    const tailwindColorClassRe =
      /\b(?:bg|text|border|fill)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b/;
    expect(swatchesSrc).not.toMatch(tailwindColorClassRe);
    expect(gradientSrc).not.toMatch(tailwindColorClassRe);
    expect(gradientSrc).not.toContain("border-white/15");
  });
});
