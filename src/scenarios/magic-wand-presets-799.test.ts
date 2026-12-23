import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MagicWandRefinePanel } from "../features/photo/MagicWandRefinePanel";
import {
  clearMagicWandClipboard,
  copyMagicWandToClipboard,
  countActiveMagicWandFavorites,
  countMagicWandDiffItems,
  createEmptyMagicWandRecipeState,
  createMagicWandHistory,
  deleteMagicWandRecipe,
  exportMagicWandPackJson,
  filterAndSortMagicWandRecipes,
  getMagicWandClipboard,
  hasMagicWandClipboard,
  importMagicWandPackJson,
  loadMagicWandRecipeState,
  MAGIC_WAND_FAVORITES_STORAGE_KEY,
  MAGIC_WAND_PACK_FORMAT,
  MAGIC_WAND_PACK_VERSION,
  MAGIC_WAND_RECIPES_STORAGE_KEY,
  MAX_MAGIC_WAND_HISTORY,
  recordMagicWandHistory,
  redoMagicWandHistory,
  sanitizeMagicWandConfigWithStats,
  saveMagicWandRecipe,
  saveMagicWandRecipeState,
  subscribeMagicWandClipboard,
  toggleMagicWandFavorite,
  undoMagicWandHistory,
} from "../features/photo/magicWandPresetStore";
import {
  applyMagicWandPreset,
  createDefaultMagicWandConfig,
  type MagicWandConfig,
} from "../features/photo/magicWandRefineEngine";

const ROOT = path.resolve(__dirname, "../..");

function readSrc(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function makeCutoutConfig(): MagicWandConfig {
  return {
    enabled: true,
    seedX: 0.15,
    seedY: 0.25,
    targetColorHex: "#F0F4F8",
    sampleMode: "color_range",
    tolerance: 48,
    contiguous: false,
    featherPx: 2.5,
    expandContractPx: 2,
    edgeContrastPct: 35,
    invertMask: true,
    actionMode: "keep_selected_subject",
  };
}

describe("Issue #799: 選択とマスク 自作レシピ・コピー貼付・2案比較・専用Undo/Redo・JSON共有・視認性改善", () => {
  afterEach(() => {
    clearMagicWandClipboard();
  });

  it("シナリオ1: 自作切り抜きレシピの保存・お気に入り先頭固定・検索・予約名保護・孤立ID除外・破損復旧", () => {
    const storage = makeMemoryStorage();
    let state = createEmptyMagicWandRecipeState();
    const cfg = makeCutoutConfig();

    // 負の検証: 空名・空白・標準4種プリセット名拒否
    expect(saveMagicWandRecipe(state, { name: "   ", config: cfg }).ok).toBe(false);
    expect(saveMagicWandRecipe(state, { name: "白背景透過", config: cfg }).ok).toBe(false);
    expect(saveMagicWandRecipe(state, { name: "緑・青背景抜き", config: cfg }).ok).toBe(false);
    expect(saveMagicWandRecipe(state, { name: "ソフト輪郭抜き", config: cfg }).ok).toBe(false);
    expect(saveMagicWandRecipe(state, { name: "フチ1px詰め", config: cfg }).ok).toBe(false);

    const s1 = saveMagicWandRecipe(state, {
      name: "EC白背景・強輪郭",
      memo: "商品小物の白フチ抑制",
      config: cfg,
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;
    state = s1.state;

    // ディープコピー保護
    cfg.tolerance = 200;
    expect(state.recipes[0].config.tolerance).toBe(48);

    // 重複名拒否
    expect(saveMagicWandRecipe(state, { name: " EC白背景・強輪郭 ", config: cfg }).ok).toBe(false);

    const s2 = saveMagicWandRecipe(state, {
      name: "人物・髪の毛ソフト",
      memo: "ポートレート輪郭保護",
      config: applyMagicWandPreset("soft_edge_cutout", createDefaultMagicWandConfig()),
    });
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;
    state = toggleMagicWandFavorite(s2.state, s1.recipe.id);

    expect(filterAndSortMagicWandRecipes(state, "", false)[0].id).toBe(s1.recipe.id);
    expect(filterAndSortMagicWandRecipes(state, "髪の毛", false).map((r) => r.name)).toEqual([
      "人物・髪の毛ソフト",
    ]);
    expect(filterAndSortMagicWandRecipes(state, "", true).map((r) => r.name)).toEqual([
      "EC白背景・強輪郭",
    ]);

    const withOrphan = { ...state, favoriteIds: [...state.favoriteIds, "mwr_orphan"] };
    expect(countActiveMagicWandFavorites(withOrphan)).toBe(1);

    saveMagicWandRecipeState(withOrphan, storage);
    const reloaded = loadMagicWandRecipeState(storage);
    expect(reloaded.recipes).toHaveLength(2);
    expect(reloaded.favoriteIds).toEqual([s1.recipe.id]);

    const afterDel = deleteMagicWandRecipe(reloaded, s1.recipe.id);
    expect(afterDel.recipes).toHaveLength(1);
    expect(afterDel.favoriteIds).toEqual([]);

    const corrupt = makeMemoryStorage();
    corrupt.setItem(MAGIC_WAND_RECIPES_STORAGE_KEY, "{broken");
    corrupt.setItem(MAGIC_WAND_FAVORITES_STORAGE_KEY, "invalid");
    expect(loadMagicWandRecipeState(corrupt)).toEqual({ recipes: [], favoriteIds: [] });
  });

  it("シナリオ2: 共有クリップボードのディープコピー分離と購読通知", () => {
    expect(hasMagicWandClipboard()).toBe(false);
    expect(getMagicWandClipboard()).toBeNull();
    const listener = vi.fn();
    const unsub = subscribeMagicWandClipboard(listener);

    const src = makeCutoutConfig();
    copyMagicWandToClipboard(src);
    expect(hasMagicWandClipboard()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    src.tolerance = 222;
    const pasted = getMagicWandClipboard();
    expect(pasted?.tolerance).toBe(48);
    if (pasted) pasted.featherPx = 29;
    expect(getMagicWandClipboard()?.featherPx).toBe(2.5);

    clearMagicWandClipboard();
    expect(hasMagicWandClipboard()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    unsub();
  });

  it("シナリオ3: 2案A/B差分項目カウントと専用Undo/Redo履歴（無変化抑止・上限50・空ガード）", () => {
    const base = createDefaultMagicWandConfig();
    const edited = makeCutoutConfig();
    expect(countMagicWandDiffItems(base, base)).toBe(0);
    expect(countMagicWandDiffItems(base, edited)).toBe(12);

    let hist = createMagicWandHistory();
    expect(undoMagicWandHistory(hist, base).config).toBeNull();
    expect(redoMagicWandHistory(hist, base).config).toBeNull();

    hist = recordMagicWandHistory(hist, base, base);
    expect(hist.past).toHaveLength(0);

    hist = recordMagicWandHistory(hist, base, edited);
    expect(hist.past).toHaveLength(1);
    const undone = undoMagicWandHistory(hist, edited);
    expect(undone.config).toEqual(base);
    const redone = redoMagicWandHistory(undone.history, base);
    expect(redone.config).toEqual(edited);

    let capped = createMagicWandHistory();
    for (let i = 1; i <= MAX_MAGIC_WAND_HISTORY + 10; i += 1) {
      capped = recordMagicWandHistory(
        capped,
        { ...base, tolerance: i - 1 },
        { ...base, tolerance: i },
      );
    }
    expect(capped.past).toHaveLength(MAX_MAGIC_WAND_HISTORY);
  });

  it("シナリオ4: JSONパック往復・内部ID非露出・重複3方針・範囲補正・破損防御", () => {
    expect(exportMagicWandPackJson([]).ok).toBe(false);

    const saved = saveMagicWandRecipe(createEmptyMagicWandRecipeState(), {
      name: "白抜け基準",
      memo: "定番",
      config: makeCutoutConfig(),
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const state = toggleMagicWandFavorite(saved.state, saved.recipe.id);

    const exp = exportMagicWandPackJson(state.recipes);
    expect(exp.ok).toBe(true);
    if (!exp.ok) return;
    expect(exp.json).not.toContain("mwr_");
    const parsed = JSON.parse(exp.json) as { format: string; version: number };
    expect(parsed.format).toBe(MAGIC_WAND_PACK_FORMAT);
    expect(parsed.version).toBe(MAGIC_WAND_PACK_VERSION);

    const fresh = importMagicWandPackJson(createEmptyMagicWandRecipeState(), exp.json, "skip");
    expect(fresh.added).toBe(1);
    expect(fresh.state.recipes[0].config).toEqual(makeCutoutConfig());

    expect(importMagicWandPackJson(state, exp.json, "skip").skipped).toBe(1);
    expect(
      importMagicWandPackJson(state, exp.json, "rename").state.recipes.map((r) => r.name),
    ).toContain("白抜け基準 (2)");

    const overwritePack = JSON.stringify({
      format: MAGIC_WAND_PACK_FORMAT,
      version: 1,
      recipes: [
        {
          name: "白抜け基準",
          memo: "更新\u0000メモ",
          config: {
            enabled: true,
            seedX: -2,
            seedY: 5,
            targetColorHex: "invalid",
            sampleMode: "bad_mode",
            tolerance: 999,
            contiguous: "nope",
            featherPx: 99,
            expandContractPx: -99,
            edgeContrastPct: 500,
            invertMask: "no",
            actionMode: "bad_action",
          },
        },
        { name: "白背景透過", config: makeCutoutConfig() },
        { name: "", config: makeCutoutConfig() },
        "bad",
      ],
    });
    const over = importMagicWandPackJson(state, overwritePack, "overwrite");
    expect(over.ok).toBe(true);
    expect(over.overwritten).toBe(1);
    expect(over.rejected).toBe(3);
    expect(over.corrected).toBe(1);
    expect(over.state.favoriteIds).toEqual([saved.recipe.id]);
    expect(over.state.recipes[0].memo).toBe("更新メモ");
    expect(over.state.recipes[0].config).toEqual({
      enabled: true,
      seedX: 0,
      seedY: 1,
      targetColorHex: "#FFFFFF",
      sampleMode: "seed_pixel",
      tolerance: 255,
      contiguous: true,
      featherPx: 30,
      expandContractPx: -20,
      edgeContrastPct: 100,
      invertMask: false,
      actionMode: "remove_selected_bg",
    });

    expect(sanitizeMagicWandConfigWithStats(null).config).toBeNull();
    expect(importMagicWandPackJson(state, "{not-json", "skip").ok).toBe(false);
    expect(importMagicWandPackJson(state, "[]", "skip").ok).toBe(false);
  });

  it("シナリオ5: 9px極小文字・disabled:opacity・固定警告背景ゼロ・未定義CSS変数ゼロ・内部ID非露出", () => {
    const src = readSrc("src/features/photo/MagicWandRefinePanel.tsx");
    const themeCss = readSrc("src/styles/theme.css");
    const definedVars = new Set([...themeCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));

    expect(src).not.toMatch(/text-\[(?:8|9|9\.5)px\]/);
    expect(src).not.toMatch(/disabled:opacity-\d+/);
    expect(src).not.toMatch(/hover:brightness-/);
    expect(src).not.toContain("rgba(217,164,65,0.14)");

    const refs = [...src.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)].map((m) => m[1]);
    expect(refs.filter((v) => !definedVars.has(v))).toEqual([]);

    const storage = makeMemoryStorage();
    const saved = saveMagicWandRecipe(createEmptyMagicWandRecipeState(), {
      name: "確認レシピ",
      memo: "非露出確認",
      config: makeCutoutConfig(),
    });
    if (saved.ok) saveMagicWandRecipeState(saved.state, storage);

    const html = renderToStaticMarkup(
      createElement(MagicWandRefinePanel, {
        config: makeCutoutConfig(),
        onChange: vi.fn(),
        onToggleCanvasSeedPick: vi.fn(),
        canvasSeedPickActive: true,
        defaultRecipesOpen: true,
        defaultShareOpen: true,
        recipeStorage: storage,
      }),
    );
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(html).not.toMatch(/text-\[(?:8|9|9\.5)px\]/);
    expect(visibleText).not.toContain("mwr_");
    expect(visibleText).not.toContain("shitateya-magic-wand-recipes");
    const fileInputTag = html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? "";
    expect(fileInputTag).not.toContain("disabled");
  });
});
