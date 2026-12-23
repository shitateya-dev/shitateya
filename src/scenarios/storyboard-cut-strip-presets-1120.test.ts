import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  parseStrictStoryboardDropIndex,
  StoryboardCutStrip,
} from "../features/storyboard/StoryboardCutStrip";
import {
  BUILTIN_STRIP_PRESETS,
  compareStripSlots,
  createStripHistory,
  DEFAULT_STRIP_VIEW_SETTINGS,
  deleteCustomStripPreset,
  exportStripCutsCsv,
  exportStripCutsMarkdown,
  exportStripPresetPackJson,
  filterAndSortStripPresets,
  hasStripLeak,
  importStripPresetPackJson,
  loadStripPresets,
  MAX_STRIP_HISTORY,
  matchesStripSettings,
  pushStripHistory,
  redoStripHistory,
  STRIP_PRESET_PACK_SCHEMA,
  STRIP_PRESET_PACK_VERSION,
  sanitizeCsvFormulaCell,
  sanitizeStripSettings,
  saveCustomStripPreset,
  saveStripPresets,
  toggleStripPresetFavorite,
  undoStripHistory,
} from "../features/storyboard/storyboardCutStripPresetStore";
import {
  createDefaultStoryboardCuts,
  createStoryboardCut,
} from "../features/storyboard/storyboardEngine";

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

describe("Issue #1120: 絵コンテボード一覧のテーマ連動配色・表示基準管理・比較・共有", () => {
  it("シナリオ1: 直書きhex・text-white・text-muted の完全撤去と parseStrictStoryboardDropIndex 維持", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/features/storyboard/StoryboardCutStrip.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toContain("text-white");
    expect(src).not.toContain("--text-muted");
    expect(src).not.toContain("--tone-red-");
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(1);

    expect(parseStrictStoryboardDropIndex("0", 3)).toBe(0);
    expect(parseStrictStoryboardDropIndex("2abc", 3)).toBeNull();
    expect(parseStrictStoryboardDropIndex("3", 3)).toBeNull();

    const html = renderToStaticMarkup(
      createElement(StoryboardCutStrip, {
        cuts: createDefaultStoryboardCuts(),
        selectedCutId: null,
        activePlaybackCutId: null,
        fps: 30,
        onSelectCut: () => {},
        onReorderCut: () => {},
        onMoveCut: () => {},
        onNudgeDurationMs: () => {},
        onDuplicateCut: () => {},
        onRemoveCut: () => {},
        onAddPictureFirstCut: () => {},
      }),
    );
    expect(html).toContain("strip-ops-bar");
    expect(html).toContain("cut-card-thumb-bg-");
    expect(html).not.toContain("重複時の扱い");
  });

  it("シナリオ2: 既定表示基準3件の保護、独自基準の保存・★先頭固定・検索・永続化・削除・破損復旧", () => {
    const storage = createMemoryStorage();
    const initial = loadStripPresets("strip-1120", storage);
    expect(initial).toHaveLength(3);
    expect(initial.map((p) => p.name)).toEqual([
      "全カット標準",
      "未解決指示優先",
      "仮絵差し替え確認",
    ]);

    expect(deleteCustomStripPreset(initial, BUILTIN_STRIP_PRESETS[0].id).deleted).toBe(false);
    expect(
      saveCustomStripPreset(initial, { name: "   ", settings: DEFAULT_STRIP_VIEW_SETTINGS }).saved,
    ).toBeNull();

    const saved = saveCustomStripPreset(initial, {
      name: "回想確認 cut_secret01",
      memo: "参考 /home/tester/board.csv",
      settings: sanitizeStripSettings({
        filterMode: "invalid_mode",
        searchQuery: "夕暮れ scene_999",
        density: "compact",
      }),
    });
    const savedPreset = saved.saved;
    expect(savedPreset).not.toBeNull();
    if (!savedPreset) throw new Error("savedPreset must exist");
    expect(hasStripLeak(savedPreset.name)).toBe(false);
    expect(hasStripLeak(savedPreset.memo)).toBe(false);
    expect(savedPreset.settings).toEqual({
      filterMode: "all",
      searchQuery: "夕暮れ",
      density: "compact",
    });

    const fav = toggleStripPresetFavorite(saved.presets, savedPreset.id);
    saveStripPresets(fav, "strip-1120", storage);
    const reloaded = loadStripPresets("strip-1120", storage);
    const sorted = filterAndSortStripPresets(reloaded, "");
    expect(sorted[0].id).toBe(savedPreset.id);
    expect(sorted[0].favorite).toBe(true);
    expect(filterAndSortStripPresets(reloaded, "回想確認")).toHaveLength(1);
    expect(deleteCustomStripPreset(reloaded, savedPreset.id).deleted).toBe(true);

    storage.setItem("strip-corrupt", "{bad json");
    expect(loadStripPresets("strip-corrupt", storage)).toHaveLength(3);
  });

  it("シナリオ3: 専用 50 手 Undo/Redo・重複抑止・2 案 A/B 比較（件数差・合計尺差）と絞り込み", () => {
    let history = createStripHistory(DEFAULT_STRIP_VIEW_SETTINGS);
    expect(pushStripHistory(history, { ...DEFAULT_STRIP_VIEW_SETTINGS }).past).toHaveLength(0);

    for (let i = 1; i <= 55; i += 1) {
      history = pushStripHistory(history, {
        filterMode: i % 2 === 0 ? "all" : "rough_board",
        searchQuery: `C-${i}`,
        density: "comfortable",
      });
    }
    expect(history.past).toHaveLength(MAX_STRIP_HISTORY);
    history = undoStripHistory(history);
    expect(history.present.searchQuery).toBe("C-54");
    history = redoStripHistory(history);
    expect(history.present.searchQuery).toBe("C-55");

    const diff = compareStripSlots(
      {
        settings: BUILTIN_STRIP_PRESETS[0].settings,
        matchedCount: 3,
        totalDurationMs: 12000,
        capturedAt: "22:00",
      },
      {
        settings: BUILTIN_STRIP_PRESETS[2].settings,
        matchedCount: 2,
        totalDurationMs: 8000,
        capturedAt: "22:01",
      },
    );
    expect(diff.diffCount).toBe(4);
    expect(diff.items.map((i) => i.label)).toEqual([
      "絞り込み",
      "検索語",
      "表示密度",
      "該当カット数",
      "合計尺",
    ]);

    const cuts = createDefaultStoryboardCuts();
    expect(
      matchesStripSettings(cuts[0], 1, {
        filterMode: "has_annotations",
        searchQuery: "",
        density: "comfortable",
      }),
    ).toBe(true);
    expect(
      matchesStripSettings(cuts[0], 0, {
        filterMode: "has_annotations",
        searchQuery: "",
        density: "comfortable",
      }),
    ).toBe(false);
  });

  it("シナリオ4: 3 形式共有（MD / 数式防御 CSV / 0 件警告 JSON）と重複 3 方針・既定保護", () => {
    const base = loadStripPresets("strip-empty", createMemoryStorage());
    const emptyPack = exportStripPresetPackJson(base);
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(JSON.parse(emptyPack.json).schema).toBe(STRIP_PRESET_PACK_SCHEMA);
    expect(JSON.parse(emptyPack.json).version).toBe(STRIP_PRESET_PACK_VERSION);

    expect(importStripPresetPackJson("{bad", base, "skip").ok).toBe(false);
    expect(
      importStripPresetPackJson(
        JSON.stringify({ schema: "other", version: 1, presets: [] }),
        base,
        "skip",
      ).ok,
    ).toBe(false);

    const packJson = JSON.stringify({
      schema: STRIP_PRESET_PACK_SCHEMA,
      version: STRIP_PRESET_PACK_VERSION,
      exportedAt: "2026-12-23T00:00:00.000Z",
      presets: [
        {
          name: "全カット標準",
          memo: "既定保護",
          favorite: true,
          settings: { filterMode: "rough_board", searchQuery: "", density: "compact" },
        },
        {
          name: "作画点検 ver_123",
          memo: "パス /Users/dev/a.csv",
          favorite: true,
          settings: { filterMode: "has_annotations", searchQuery: "", density: "compact" },
        },
      ],
    });

    const skipRes = importStripPresetPackJson(packJson, base, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.imported).toBe(1);
    expect(skipRes.skipped).toBe(1);

    const overwriteRes = importStripPresetPackJson(packJson, skipRes.presets, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(1);
    expect(overwriteRes.renamed).toBe(1);
    expect(
      overwriteRes.presets.find((p) => p.id === BUILTIN_STRIP_PRESETS[0].id)?.settings.filterMode,
    ).toBe("all");

    const renameRes = importStripPresetPackJson(packJson, skipRes.presets, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(2);

    // 数式防御 + 内部ID非露出
    expect(sanitizeCsvFormulaCell("=HYPERLINK('x')")).toBe("'=HYPERLINK('x')");
    const formulaCut = createStoryboardCut({
      cutId: "cut_hidden_01",
      cutCode: "C-777",
      title: "=SUM(A1:A2)",
      durationMs: 2500,
      dialogue: "+cmd|' /C calc'!A0",
    });
    const md = exportStripCutsMarkdown([formulaCut], [], 30, skipRes.presets);
    const csv = exportStripCutsCsv([formulaCut], [], 30, skipRes.presets);
    expect(md).toContain("# 絵コンテカット進行一覧表");
    expect(hasStripLeak(md)).toBe(false);
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("'+cmd");
    expect(hasStripLeak(csv)).toBe(false);
  });
});
