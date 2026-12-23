import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PresetTunerPanel } from "../features/presets/PresetTunerPanel";
import {
  BUILTIN_TUNER_RECIPES,
  compareTunerSnapshots,
  createTunerHistory,
  DEFAULT_TUNER_CURVE,
  deleteCustomTunerRecipe,
  exportTunerRecipePackJson,
  exportTunerSpecCsv,
  exportTunerSpecMarkdown,
  filterAndSortTunerRecipes,
  hasLeakText,
  importTunerRecipePackJson,
  loadTunerRecipes,
  MAX_TUNER_HISTORY,
  type PresetTunerSnapshot,
  pushTunerHistory,
  redoTunerHistory,
  sanitizeCsvFormulaCell,
  sanitizeTunerSnapshot,
  saveCustomTunerRecipe,
  saveTunerRecipes,
  TUNER_RECIPE_PACK_SCHEMA,
  TUNER_RECIPE_PACK_VERSION,
  toggleTunerRecipeFavorite,
  undoTunerHistory,
} from "../features/presets/presetTunerRecipeStore";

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

function makeSnapshot(overrides: Partial<PresetTunerSnapshot> = {}): PresetTunerSnapshot {
  return sanitizeTunerSnapshot({
    durationMs: 400,
    curve: DEFAULT_TUNER_CURVE,
    parameters: {},
    effects: [],
    colorGrade: null,
    cropMask: null,
    subtitleStyle: null,
    keyframeCount: 0,
    ...overrides,
  });
}

describe("Issue #1106: プリセット詳細調整欄の全体履歴・2案比較・独自レシピ管理・3形式共有", () => {
  it("シナリオ1: 標準調整見本3件保護、独自レシピ保存・★先頭固定・検索・永続化・削除・破損復旧", () => {
    const storage = createMemoryStorage();
    const initial = loadTunerRecipes("tuner-1106", storage);
    expect(initial).toHaveLength(3);
    expect(initial.map((r) => r.name)).toEqual([
      "キビキビ強調ズーム",
      "やわらかシネマフェード",
      "SNS短尺テロップ導入",
    ]);

    // 既定見本の削除拒否
    const blocked = deleteCustomTunerRecipe(initial, BUILTIN_TUNER_RECIPES[0].id);
    expect(blocked.deleted).toBe(false);
    expect(blocked.recipes).toHaveLength(3);

    // 負の検証: 空名拒否・範囲外数値クランプ・内部ID/パス/禁止数式表記除去
    expect(
      saveCustomTunerRecipe(initial, { name: "   ", snapshot: makeSnapshot() }).saved,
    ).toBeNull();

    const saved = saveCustomTunerRecipe(initial, {
      name: "春セール強調 builtin_secret cubic-bezier(0,0,1,1)",
      memo: "参照 /home/user/demo.json t=0.50 → y=0.75",
      snapshot: sanitizeTunerSnapshot({
        durationMs: 99999,
        curve: { x1: 5, y1: -9, x2: -2, y2: 10 },
        parameters: { gain: { kind: "range", value: 99, min: 0, max: 10 } },
        effects: [{ kind: "glow", enabled: true, intensity: 500, params: {} }],
        keyframeCount: 999,
      }),
    });
    const savedRecipe = saved.saved;
    expect(savedRecipe).not.toBeNull();
    if (!savedRecipe) throw new Error("savedRecipe must exist");
    expect(hasLeakText(savedRecipe.name)).toBe(false);
    expect(hasLeakText(savedRecipe.memo)).toBe(false);
    expect(savedRecipe.snapshot.durationMs).toBe(5000);
    expect(savedRecipe.snapshot.curve).toEqual({ x1: 1, y1: -2, x2: 0, y2: 2 });
    expect(savedRecipe.snapshot.effects[0].intensity).toBe(100);
    expect(savedRecipe.snapshot.keyframeCount).toBe(200);

    // ★先頭固定＆永続化復元
    const fav = toggleTunerRecipeFavorite(saved.recipes, savedRecipe.id);
    saveTunerRecipes(fav, "tuner-1106", storage);
    const reloaded = loadTunerRecipes("tuner-1106", storage);
    const sorted = filterAndSortTunerRecipes(reloaded, "");
    expect(sorted[0].id).toBe(savedRecipe.id);
    expect(sorted[0].favorite).toBe(true);
    expect(filterAndSortTunerRecipes(reloaded, "春セール")).toHaveLength(1);

    // 削除可能
    const removed = deleteCustomTunerRecipe(reloaded, savedRecipe.id);
    expect(removed.deleted).toBe(true);
    expect(removed.recipes).toHaveLength(3);

    // 破損 JSON 復旧
    storage.setItem("tuner-corrupt", "{bad json");
    expect(loadTunerRecipes("tuner-corrupt", storage)).toHaveLength(3);
  });

  it("シナリオ2: 全体調整の専用 50 手 Undo/Redo・重複抑止・2案比較 8 項目差分", () => {
    let history = createTunerHistory(makeSnapshot({ durationMs: 300 }));
    expect(pushTunerHistory(history, makeSnapshot({ durationMs: 300 })).past).toHaveLength(0);

    for (let i = 1; i <= 55; i += 1) {
      history = pushTunerHistory(history, makeSnapshot({ durationMs: 300 + i * 10 }));
    }
    expect(history.past).toHaveLength(MAX_TUNER_HISTORY);
    expect(history.present.durationMs).toBe(850);

    history = undoTunerHistory(history);
    expect(history.present.durationMs).toBe(840);
    history = redoTunerHistory(history);
    expect(history.present.durationMs).toBe(850);

    const diff = compareTunerSnapshots(
      BUILTIN_TUNER_RECIPES[0].snapshot,
      BUILTIN_TUNER_RECIPES[1].snapshot,
    );
    expect(diff.diffCount).toBe(2);
    expect(diff.items).toHaveLength(8);
  });

  it("シナリオ3: 3形式出力（MD / 数式防御CSV / 0件警告JSON）と重複3方針・既定保護", () => {
    const base = loadTunerRecipes("tuner-empty", createMemoryStorage());
    const emptyPack = exportTunerRecipePackJson(base);
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(JSON.parse(emptyPack.json).schema).toBe(TUNER_RECIPE_PACK_SCHEMA);
    expect(JSON.parse(emptyPack.json).version).toBe(TUNER_RECIPE_PACK_VERSION);

    expect(importTunerRecipePackJson("{broken", base, "skip").ok).toBe(false);
    expect(
      importTunerRecipePackJson(
        JSON.stringify({ schema: "wrong", version: 1, recipes: [] }),
        base,
        "skip",
      ).ok,
    ).toBe(false);

    const packJson = JSON.stringify({
      schema: TUNER_RECIPE_PACK_SCHEMA,
      version: TUNER_RECIPE_PACK_VERSION,
      exportedAt: "2026-12-23T00:00:00.000Z",
      recipes: [
        {
          name: "キビキビ強調ズーム",
          memo: "既定と同名でも上書きさせない",
          favorite: true,
          snapshot: { durationMs: 999, curve: { x1: 0.5, y1: 0.5, x2: 0.5, y2: 0.5 } },
        },
        {
          name: "縦型タイトル導入 macro_123",
          memo: "パス /Users/dev/x.json 除去",
          favorite: true,
          snapshot: { durationMs: 360, curve: { x1: 0.2, y1: 1.1, x2: 0.3, y2: 1 } },
        },
      ],
    });

    const skipRes = importTunerRecipePackJson(packJson, base, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.imported).toBe(1);
    expect(skipRes.skipped).toBe(1);

    const overwriteRes = importTunerRecipePackJson(packJson, skipRes.recipes, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(1);
    expect(overwriteRes.renamed).toBe(1);
    expect(
      overwriteRes.recipes.find((r) => r.id === BUILTIN_TUNER_RECIPES[0].id)?.snapshot.durationMs,
    ).toBe(280);

    const renameRes = importTunerRecipePackJson(packJson, skipRes.recipes, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(2);

    // Markdown & CSV 数式インジェクション防御
    expect(sanitizeCsvFormulaCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");
    const md = exportTunerSpecMarkdown(
      "=HYPERLINK('x')",
      "トランジション",
      makeSnapshot({ durationMs: 400 }),
      skipRes.recipes,
    );
    expect(md).toContain("# プリセット演出調整仕様書");
    expect(hasLeakText(md)).toBe(false);

    const csv = exportTunerSpecCsv(
      "=SUM(A1:A2)",
      "+危険",
      makeSnapshot({ durationMs: 400 }),
      skipRes.recipes,
    );
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("'+危険");
    expect(hasLeakText(csv)).toBe(false);
  });

  it("シナリオ4: SSR 安全性・非重複ラベル・トークン衛生・禁則表記非露出", () => {
    const html = renderToStaticMarkup(createElement(PresetTunerPanel));
    expect(html).toContain("tuner-ops-bar");
    expect(html).toContain("全体履歴 0/50");
    expect(html).not.toContain("重複方針");
    expect(html).not.toContain("builtin_");
    expect(html).not.toContain("cubic-bezier(");
    expect(html).not.toContain("t=0.50 → y=");

    const source = readFileSync(
      resolve(process.cwd(), "src/features/presets/PresetTunerPanel.tsx"),
      "utf8",
    );
    expect(source).not.toContain("--text-muted");
    expect(source).not.toContain("--tone-red-");
    expect(source).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(source).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(source).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(source).not.toContain("text-white");
    expect(source).not.toContain("重複時の扱い");
    expect((source.match(/重複方針/g) ?? []).length).toBe(1);
  });
});
