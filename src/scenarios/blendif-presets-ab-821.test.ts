import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlendIfPanel } from "../features/photo/BlendIfPanel";
import {
  applyBlendIfPreset,
  type BlendIfConfig,
  createDefaultBlendIfConfig,
} from "../features/photo/blendIfEngine";
import {
  BLEND_IF_FAVORITES_STORAGE_KEY,
  BLEND_IF_PACK_FORMAT,
  BLEND_IF_PACK_VERSION,
  BLEND_IF_RECIPES_STORAGE_KEY,
  clearBlendIfClipboard,
  copyBlendIfToClipboard,
  countActiveBlendIfFavorites,
  countBlendIfDiffItems,
  createBlendIfHistory,
  createEmptyBlendIfRecipeState,
  deleteBlendIfRecipe,
  exportBlendIfPackJson,
  filterAndSortBlendIfRecipes,
  getBlendIfClipboard,
  hasBlendIfClipboard,
  importBlendIfPackJson,
  loadBlendIfRecipeState,
  MAX_BLEND_IF_HISTORY,
  recordBlendIfHistory,
  redoBlendIfHistory,
  sanitizeBlendIfConfigWithStats,
  saveBlendIfRecipe,
  saveBlendIfRecipeState,
  subscribeBlendIfClipboard,
  toggleBlendIfFavorite,
  undoBlendIfHistory,
} from "../features/photo/blendIfPresetStore";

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

function makeSkyBlendConfig(): BlendIfConfig {
  return {
    enabled: true,
    channel: "blue",
    thisLayer: { blackClip: 12, blackFeather: 58, whiteFeather: 196, whiteClip: 244 },
    underlyingLayer: { blackClip: 20, blackFeather: 84, whiteFeather: 210, whiteClip: 250 },
  };
}

describe("Issue #821: 輝度ブレンド条件 自作レシピ・コピー貼付・2案比較・専用Undo/Redo・JSON共有", () => {
  afterEach(() => {
    clearBlendIfClipboard();
  });

  it("シナリオ1: 自作ブレンド条件レシピの保存・お気に入り先頭固定・検索・予約名保護・孤立ID除外・破損復旧", () => {
    const storage = makeMemoryStorage();
    let state = createEmptyBlendIfRecipeState();
    const cfg = makeSkyBlendConfig();

    expect(saveBlendIfRecipe(state, { name: "   ", config: cfg }).ok).toBe(false);
    expect(saveBlendIfRecipe(state, { name: "暗部抜き（光・炎・煙）", config: cfg }).ok).toBe(
      false,
    );
    expect(saveBlendIfRecipe(state, { name: "明部抜き（影・質感）", config: cfg }).ok).toBe(false);
    expect(saveBlendIfRecipe(state, { name: "下層の明部へなじませる", config: cfg }).ok).toBe(
      false,
    );
    expect(saveBlendIfRecipe(state, { name: "下層の暗部へなじませる", config: cfg }).ok).toBe(
      false,
    );

    const s1 = saveBlendIfRecipe(state, {
      name: "空雲なじませ・軟",
      memo: "夕景バナーの青空合成",
      config: cfg,
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;
    state = s1.state;

    cfg.thisLayer.blackClip = 99;
    expect(state.recipes[0].config.thisLayer.blackClip).toBe(12);
    expect(saveBlendIfRecipe(state, { name: " 空雲なじませ・軟 ", config: cfg }).ok).toBe(false);

    const s2 = saveBlendIfRecipe(state, {
      name: "紙テクスチャ透過",
      memo: "白地を軽く抜く",
      config: applyBlendIfPreset("remove_bright_shadow"),
    });
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;
    state = toggleBlendIfFavorite(s2.state, s1.recipe.id);

    expect(filterAndSortBlendIfRecipes(state, "", false)[0].id).toBe(s1.recipe.id);
    expect(filterAndSortBlendIfRecipes(state, "紙", false).map((r) => r.name)).toEqual([
      "紙テクスチャ透過",
    ]);
    expect(filterAndSortBlendIfRecipes(state, "", true).map((r) => r.name)).toEqual([
      "空雲なじませ・軟",
    ]);

    const withOrphan = { ...state, favoriteIds: [...state.favoriteIds, "bir_orphan"] };
    expect(countActiveBlendIfFavorites(withOrphan)).toBe(1);

    saveBlendIfRecipeState(withOrphan, storage);
    const reloaded = loadBlendIfRecipeState(storage);
    expect(reloaded.recipes).toHaveLength(2);
    expect(reloaded.favoriteIds).toEqual([s1.recipe.id]);

    const afterDel = deleteBlendIfRecipe(reloaded, s1.recipe.id);
    expect(afterDel.recipes).toHaveLength(1);
    expect(afterDel.favoriteIds).toEqual([]);

    const corrupt = makeMemoryStorage();
    corrupt.setItem(BLEND_IF_RECIPES_STORAGE_KEY, "{broken");
    corrupt.setItem(BLEND_IF_FAVORITES_STORAGE_KEY, "bad");
    expect(loadBlendIfRecipeState(corrupt)).toEqual({ recipes: [], favoriteIds: [] });
  });

  it("シナリオ2: 共有クリップボードのディープコピー分離と購読通知", () => {
    expect(hasBlendIfClipboard()).toBe(false);
    expect(getBlendIfClipboard()).toBeNull();
    const listener = vi.fn();
    const unsub = subscribeBlendIfClipboard(listener);

    const src = makeSkyBlendConfig();
    copyBlendIfToClipboard(src);
    expect(hasBlendIfClipboard()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    src.thisLayer.blackClip = 120;
    const pasted = getBlendIfClipboard();
    expect(pasted?.thisLayer.blackClip).toBe(12);
    if (pasted) pasted.underlyingLayer.whiteClip = 100;
    expect(getBlendIfClipboard()?.underlyingLayer.whiteClip).toBe(250);

    clearBlendIfClipboard();
    expect(hasBlendIfClipboard()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    unsub();
  });

  it("シナリオ3: 2案A/B差分カウントと専用Undo/Redo履歴（無変化抑止・上限50・空ガード）", () => {
    const base = createDefaultBlendIfConfig();
    const edited = makeSkyBlendConfig();
    expect(countBlendIfDiffItems(base, base)).toBe(0);
    expect(countBlendIfDiffItems(base, edited)).toBe(10);

    let hist = createBlendIfHistory();
    expect(undoBlendIfHistory(hist, base).config).toBeNull();
    expect(redoBlendIfHistory(hist, base).config).toBeNull();

    hist = recordBlendIfHistory(hist, base, base);
    expect(hist.past).toHaveLength(0);

    hist = recordBlendIfHistory(hist, base, edited);
    expect(hist.past).toHaveLength(1);
    const undone = undoBlendIfHistory(hist, edited);
    expect(undone.config).toEqual(base);
    const redone = redoBlendIfHistory(undone.history, base);
    expect(redone.config).toEqual(edited);

    let capped = createBlendIfHistory();
    for (let i = 1; i <= MAX_BLEND_IF_HISTORY + 10; i += 1) {
      capped = recordBlendIfHistory(
        capped,
        { ...base, thisLayer: { ...base.thisLayer, blackClip: i - 1, blackFeather: i - 1 } },
        { ...base, thisLayer: { ...base.thisLayer, blackClip: i, blackFeather: i } },
      );
    }
    expect(capped.past).toHaveLength(MAX_BLEND_IF_HISTORY);
  });

  it("シナリオ4: JSONパック往復・内部ID非露出・重複3方針・0〜255単調順序正規化・破損防御", () => {
    expect(exportBlendIfPackJson([]).ok).toBe(false);

    const saved = saveBlendIfRecipe(createEmptyBlendIfRecipeState(), {
      name: "夕景空",
      memo: "標準",
      config: makeSkyBlendConfig(),
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const state = toggleBlendIfFavorite(saved.state, saved.recipe.id);

    const exp = exportBlendIfPackJson(state.recipes);
    expect(exp.ok).toBe(true);
    if (!exp.ok) return;
    expect(exp.json).not.toContain("bir_");
    const parsed = JSON.parse(exp.json) as { format: string; version: number };
    expect(parsed.format).toBe(BLEND_IF_PACK_FORMAT);
    expect(parsed.version).toBe(BLEND_IF_PACK_VERSION);

    const fresh = importBlendIfPackJson(createEmptyBlendIfRecipeState(), exp.json, "skip");
    expect(fresh.added).toBe(1);
    expect(fresh.state.recipes[0].config).toEqual(makeSkyBlendConfig());

    expect(importBlendIfPackJson(state, exp.json, "skip").skipped).toBe(1);
    expect(
      importBlendIfPackJson(state, exp.json, "rename").state.recipes.map((r) => r.name),
    ).toContain("夕景空 (2)");

    const overwritePack = JSON.stringify({
      format: BLEND_IF_PACK_FORMAT,
      version: 1,
      recipes: [
        {
          name: "夕景空",
          memo: "更新\u0000メモ",
          config: {
            enabled: "invalid",
            channel: "unknown",
            thisLayer: { blackClip: 180, blackFeather: 50, whiteFeather: 300, whiteClip: 120 },
            underlyingLayer: { blackClip: -20, blackFeather: 10, whiteFeather: 40, whiteClip: 5 },
          },
        },
        { name: "暗部抜き（光・炎・煙）", config: makeSkyBlendConfig() },
        { name: "", config: makeSkyBlendConfig() },
        "bad",
      ],
    });
    const over = importBlendIfPackJson(state, overwritePack, "overwrite");
    expect(over.ok).toBe(true);
    expect(over.overwritten).toBe(1);
    expect(over.rejected).toBe(3);
    expect(over.corrected).toBe(1);
    expect(over.state.favoriteIds).toEqual([saved.recipe.id]);
    expect(over.state.recipes[0].memo).toBe("更新メモ");
    const t = over.state.recipes[0].config.thisLayer;
    expect(t.blackClip).toBeLessThanOrEqual(t.blackFeather);
    expect(t.blackFeather).toBeLessThanOrEqual(t.whiteFeather);
    expect(t.whiteFeather).toBeLessThanOrEqual(t.whiteClip);
    const u = over.state.recipes[0].config.underlyingLayer;
    expect(u.blackClip).toBe(0);
    expect(u.blackClip).toBeLessThanOrEqual(u.blackFeather);
    expect(u.blackFeather).toBeLessThanOrEqual(u.whiteFeather);
    expect(u.whiteFeather).toBeLessThanOrEqual(u.whiteClip);

    expect(sanitizeBlendIfConfigWithStats(null).config).toBeNull();
    expect(importBlendIfPackJson(state, "{not-json", "skip").ok).toBe(false);
    expect(importBlendIfPackJson(state, "[]", "skip").ok).toBe(false);
  });

  it("シナリオ5: 10px以上・未定義CSS変数ゼロ・disabled:opacity-100以外の低不透明度ゼロ・内部ID非露出", () => {
    const src = readSrc("src/features/photo/BlendIfPanel.tsx");
    const themeCss = readSrc("src/styles/theme.css");
    const definedVars = new Set([...themeCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));

    expect(src).not.toMatch(/text-\[(?:8|9|9\.5)px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?:30|35|40|45|50)\b/);
    expect(src).not.toMatch(/hover:brightness-/);

    const refs = [...src.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)].map((m) => m[1]);
    expect(refs.filter((v) => !definedVars.has(v))).toEqual([]);

    const storage = makeMemoryStorage();
    const saved = saveBlendIfRecipe(createEmptyBlendIfRecipeState(), {
      name: "確認レシピ",
      memo: "非露出確認",
      config: makeSkyBlendConfig(),
    });
    if (saved.ok) saveBlendIfRecipeState(saved.state, storage);

    const html = renderToStaticMarkup(
      createElement(BlendIfPanel, {
        config: makeSkyBlendConfig(),
        onChange: vi.fn(),
        defaultRecipesOpen: true,
        defaultShareOpen: true,
        recipeStorage: storage,
      }),
    );
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(html).not.toMatch(/text-\[(?:8|9|9\.5)px\]/);
    expect(visibleText).not.toContain("bir_");
    expect(visibleText).not.toContain("shitateya-blend-if-recipes");
    const fileInputTag = html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? "";
    expect(fileInputTag).not.toContain("disabled");
  });
});
