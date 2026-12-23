import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PresetsBrowserPanel } from "../features/presets/PresetsBrowserPanel";
import { getBuiltinPresets } from "../features/presets/presetCatalog";
import {
  buildPresetCatalogPack,
  CSV_UTF8_BOM,
  escapeCsvCell,
  exportPresetsCsv,
  exportPresetsJson,
  exportPresetsMarkdown,
  formatPresetImportSummary,
  loadPresetFavoriteNames,
  loadPresetNotesByName,
  loadSavedPresetPacks,
  PRESET_CATALOG_PACK_FORMAT,
  PRESET_CATALOG_PACK_VERSION,
  PRESET_FAVORITES_STORAGE_KEY,
  PRESET_NOTES_STORAGE_KEY,
  PRESET_SAVED_PACKS_STORAGE_KEY,
  planPresetCatalogImport,
  savePresetFavoriteNames,
  savePresetNotesByName,
  saveSavedPresetPacks,
  sortPresetsFavoritesFirst,
} from "../features/presets/presetsBrowserStore";

const PANEL_PATH = resolve(__dirname, "../features/presets/PresetsBrowserPanel.tsx");

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("Issue #913: プリセット・マクロ一覧の視認性改善・お気に入り管理・並び替え・3形式カタログ共有", () => {
  it("シナリオ 1: 極小 text-[9px] 6 箇所と disabled:opacity-40 が解消され、固定色・裸ホバーがゼロ", () => {
    const src = readFileSync(PANEL_PATH, "utf-8");

    expect(src).not.toContain("text-[9px]");
    expect(src).not.toContain("text-[9.5px]");
    expect(src).not.toContain("disabled:opacity-40");
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])\b/);

    const bareBrightness = src.match(/(?<![a-z]:)hover:brightness-\d+/g) ?? [];
    expect(bareBrightness).toEqual([]);

    const html = renderToStaticMarkup(
      createElement(PresetsBrowserPanel, { activeStudioMode: "audio" }),
    );
    expect(html).toContain('data-testid="presets-controls-bar"');
    expect(html).toContain('data-testid="presets-favorites-only-btn"');
    expect(html).toContain('data-testid="presets-sort-select"');
    expect(html).toContain('data-testid="presets-match-count"');
    expect(html).toContain('data-testid="presets-share-drawer"');
    expect(html).toContain("disabled:border-[var(--select-border-disabled)]");
    expect(html).toContain("disabled:bg-[var(--select-bg-disabled)]");
    expect(html).toContain("disabled:text-[var(--select-fg-disabled)]");
    expect(html).toContain("disabled:opacity-100");
    expect((html.match(/重複時/g) ?? []).length).toBe(1);
  });

  it("シナリオ 2: ★お気に入り先頭固定・並び替え（おすすめ／名前順／尺順）・破損ストレージ復旧", () => {
    const sample = getBuiltinPresets().slice(0, 5);
    const target = sample[3];
    expect(target).toBeDefined();
    if (!target) return;

    const favSet = new Set([target.name]);
    for (const mode of ["recommended", "name", "duration"] as const) {
      const sorted = sortPresetsFavoritesFirst(sample, favSet, mode);
      expect(sorted[0]?.name).toBe(target.name);
    }

    const byName = sortPresetsFavoritesFirst(sample, new Set(), "name");
    expect(byName.length).toBe(sample.length);

    // 破損した localStorage からの安全復旧
    const mem = createMemoryStorage();
    mem.setItem(PRESET_FAVORITES_STORAGE_KEY, "{broken");
    mem.setItem(PRESET_NOTES_STORAGE_KEY, "[]");
    mem.setItem(PRESET_SAVED_PACKS_STORAGE_KEY, "{broken");
    expect(loadPresetFavoriteNames(mem)).toEqual([]);
    expect(loadPresetNotesByName(mem)).toEqual({});
    expect(loadSavedPresetPacks(mem)).toEqual([]);

    savePresetFavoriteNames([target.name, target.name], mem);
    expect(loadPresetFavoriteNames(mem)).toEqual([target.name]);
    savePresetNotesByName({ [target.name]: "よく使うカット用" }, mem);
    expect(loadPresetNotesByName(mem)[target.name]).toBe("よく使うカット用");
    saveSavedPresetPacks(
      [{ titleJa: "定番集", itemCount: 5, favoriteCount: 1, savedAtIso: "2026-12-23 16:50" }],
      mem,
    );
    expect(loadSavedPresetPacks(mem)).toHaveLength(1);
  });

  it("シナリオ 3: 3 形式カタログ書出（内部 ID 非露出・CSV BOM＋数式防御）と JSON 読込（重複 3 方針・サニタイズ・破損防御）", () => {
    const sample = getBuiltinPresets().slice(0, 3);
    const first = sample[0];
    expect(first).toBeDefined();
    if (!first) return;

    const favSet = new Set([first.name]);
    const notes = { [first.name]: '=CMD|"a,b"@risk' };

    const md = exportPresetsMarkdown(sample, favSet, notes, "共有カタログ");
    const csv = exportPresetsCsv(sample, favSet, notes, "共有カタログ");
    const json = exportPresetsJson(sample, favSet, notes, "共有カタログ");

    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell('=CMD|"a,b"@risk')).toBe(`"'=CMD|""a,b""@risk"`);
    expect(csv).toContain(`"'=CMD|""a,b""@risk"`);

    for (const out of [md, csv, json]) {
      expect(out).not.toContain('"id"');
      expect(out).not.toContain("presetId");
      expect(out).not.toContain("is_builtin");
    }

    // 破損 JSON / 未対応形式 / 空入力
    expect(planPresetCatalogImport("", sample, [], {}, [], "skip").ok).toBe(false);
    expect(planPresetCatalogImport("{bad", sample, [], {}, [], "skip").ok).toBe(false);
    expect(
      planPresetCatalogImport(
        JSON.stringify({ format: "unknown", version: 99, items: [] }),
        sample,
        [],
        {},
        [],
        "skip",
      ).ok,
    ).toBe(false);

    const pack = buildPresetCatalogPack(sample, favSet, notes, "共有カタログ");
    const firstPackItem = pack.items[0];
    expect(firstPackItem).toBeDefined();
    if (!firstPackItem) return;

    const tampered = {
      format: PRESET_CATALOG_PACK_FORMAT,
      version: PRESET_CATALOG_PACK_VERSION,
      titleJa: "共有カタログ\u0007",
      items: [
        {
          ...firstPackItem,
          durationMs: -50,
          originLabel: "無効区分",
          favorite: true,
          note: "更新メモ\u0000",
        },
        {
          ...firstPackItem,
          name: "未登録テストプリセット",
          favorite: false,
          note: "未登録",
        },
      ],
    };

    const existingSaved = [
      { titleJa: "共有カタログ", itemCount: 1, favoriteCount: 1, savedAtIso: "2026-12-23 16:40" },
    ];

    // 1. skip: 既存★・メモを保護
    const skipRes = planPresetCatalogImport(
      JSON.stringify(tampered),
      sample,
      [first.name],
      { [first.name]: "既存メモ" },
      existingSaved,
      "skip",
    );
    expect(skipRes.ok).toBe(true);
    if (!skipRes.ok) return;
    expect(skipRes.stats.skipped).toBe(1);
    expect(skipRes.stats.unmatched).toBe(1);
    expect(skipRes.stats.sanitizedCount).toBeGreaterThan(0);
    expect(skipRes.nextNotesByName[first.name]).toBe("既存メモ");
    expect(skipRes.stats.savedPackAction).toBe("skipped");

    // 2. overwrite: 既存メモを更新・範囲外丸め
    const owRes = planPresetCatalogImport(
      JSON.stringify(tampered),
      sample,
      [first.name],
      { [first.name]: "既存メモ" },
      existingSaved,
      "overwrite",
    );
    expect(owRes.ok).toBe(true);
    if (!owRes.ok) return;
    expect(owRes.stats.overwritten).toBe(1);
    expect(owRes.nextNotesByName[first.name]).toBe("更新メモ");
    expect(owRes.pack.items[0]?.durationMs).toBe(0);
    expect(owRes.stats.savedPackAction).toBe("overwritten");

    // 3. rename: 既存★・メモを保護し別名比較案として保存
    const rnRes = planPresetCatalogImport(
      JSON.stringify(tampered),
      sample,
      [first.name],
      { [first.name]: "既存メモ" },
      existingSaved,
      "rename",
    );
    expect(rnRes.ok).toBe(true);
    if (!rnRes.ok) return;
    expect(rnRes.stats.savedPackAction).toBe("renamed");
    expect(rnRes.stats.savedTitleJa).toBe("共有カタログ（別名 2）");
    expect(rnRes.nextNotesByName[first.name]).toBe("既存メモ");
    expect(formatPresetImportSummary(rnRes.stats)).toContain("別名保存");
  });
});
