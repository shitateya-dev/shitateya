import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDefaultHslMixerState,
  createDefaultLevelsChannel,
  createDefaultLevelsState,
  type HslMixerState,
  type LevelsState,
  PhotoLevelsHslPanel,
} from "../features/inspector/PhotoLevelsHslPanel";
import {
  clearLevelsHslClipboard,
  copyLevelsHslToClipboard,
  countActivePhotoLevelsHslFavorites,
  countLevelsHslDiffItems,
  createEmptyPhotoLevelsHslRecipeState,
  createLevelsHslHistory,
  deletePhotoLevelsHslRecipe,
  exportPhotoLevelsHslPackJson,
  filterAndSortPhotoLevelsHslRecipes,
  getLevelsHslClipboard,
  hasLevelsHslClipboard,
  importPhotoLevelsHslPackJson,
  loadPhotoLevelsHslRecipeState,
  MAX_LEVELS_HSL_HISTORY,
  PHOTO_LEVELS_HSL_FAVORITES_STORAGE_KEY,
  PHOTO_LEVELS_HSL_PACK_FORMAT,
  PHOTO_LEVELS_HSL_PACK_VERSION,
  PHOTO_LEVELS_HSL_RECIPES_STORAGE_KEY,
  recordLevelsHslHistory,
  redoLevelsHslHistory,
  sanitizeHslBand,
  sanitizeLevelsChannel,
  savePhotoLevelsHslRecipe,
  savePhotoLevelsHslRecipeState,
  subscribeLevelsHslClipboard,
  togglePhotoLevelsHslFavorite,
  undoLevelsHslHistory,
} from "../features/inspector/photoLevelsHslPresetStore";
import { photoCompareEyedropperActions } from "../features/photo/photoCompareEyedropperStore";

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

function makeWarmLevels(): LevelsState {
  return {
    rgb: { inputBlack: 12, gamma: 1.18, inputWhite: 242, outputBlack: 4, outputWhite: 252 },
    r: { inputBlack: 6, gamma: 1.08, inputWhite: 248, outputBlack: 0, outputWhite: 255 },
    g: createDefaultLevelsChannel(),
    b: { inputBlack: 0, gamma: 0.92, inputWhite: 255, outputBlack: 0, outputWhite: 244 },
  };
}

function makeVividHsl(): HslMixerState {
  const base = createDefaultHslMixerState();
  return {
    ...base,
    master: { hue: 4, saturation: 12, lightness: 2 },
    red: { hue: -6, saturation: 18, lightness: 5 },
    orange: { hue: 3, saturation: -10, lightness: 8 },
    blue: { hue: -12, saturation: 24, lightness: -6 },
  };
}

describe("Issue #760: 写真レベル補正・HSLミキサー 明暗視認性・自作レシピ・コピー貼付・A/B・Undo/Redo・JSON共有", () => {
  afterEach(() => {
    clearLevelsHslClipboard();
    photoCompareEyedropperActions.disarmEyedropper();
  });

  it("シナリオ1: 選択中 RGB/R/G/B チャンネルタブとスポイト選択状態がテーマ連動 CSS 変数のみを使用する", () => {
    const src = readSrc("src/features/inspector/PhotoLevelsHslPanel.tsx");
    const themeCss = readSrc("src/styles/theme.css");
    const definedVars = new Set([...themeCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));

    // 直書きの白系固定色や Tailwind cyan 固定パレット、text-[9px] を残さない
    expect(src).not.toMatch(/text-cyan-100|border-cyan-400|bg-cyan-500\/20|ring-cyan-400/);
    expect(src).not.toContain("style={{ color: active ? ch.strokeHex");
    expect(src).not.toContain("text-[9px]");

    // 4 チャンネル選択文字・ドットおよびスポイト武装状態が theme.css 定義済みトークンのみ参照
    const requiredTokens = [
      "--text-primary",
      "--btn-danger-fg",
      "--tone-emerald-fg",
      "--tone-blue-fg",
      "--tone-cyan-border",
      "--tone-cyan-bg",
      "--tone-cyan-fg",
      "--axis-x-fg",
      "--axis-y-fg",
      "--axis-z-fg",
      "--bg-active",
    ];
    for (const token of requiredTokens) {
      expect(definedVars.has(token), `${token} missing in theme.css`).toBe(true);
    }

    // 実レンダリング（RGB/R/G/B 全 4 チャンネル選択＋スポイト武装状態）
    photoCompareEyedropperActions.armEyedropper("black");
    for (const ch of ["rgb", "r", "g", "b"] as const) {
      const html = renderToStaticMarkup(
        createElement(PhotoLevelsHslPanel, {
          initialLevelsChannel: ch,
          recipeStorage: makeMemoryStorage(),
        }),
      );
      expect(html).toContain(`data-levels-channel="${ch}"`);
      expect(html).toContain('data-armed="true"');
      expect(html).toContain("text-[var(--tone-cyan-fg)]");
      expect(html).not.toContain("color:#e6e8ec");
    }
  });

  it("シナリオ2: 4ch レベル＋9帯 HSL 複合レシピの保存・お気に入り固定・検索・永続化・負の検証", () => {
    const storage = makeMemoryStorage();
    let state = createEmptyPhotoLevelsHslRecipeState();

    // 負の検証: 空名・空白のみ拒否
    expect(
      savePhotoLevelsHslRecipe(state, {
        name: "   ",
        levels: createDefaultLevelsState(),
        hsl: createDefaultHslMixerState(),
      }).ok,
    ).toBe(false);

    const levels1 = makeWarmLevels();
    const hsl1 = makeVividHsl();
    const saved1 = savePhotoLevelsHslRecipe(state, {
      name: "白背景くっきり",
      memo: "EC商品写真の白飛び防止",
      levels: levels1,
      hsl: hsl1,
    });
    expect(saved1.ok).toBe(true);
    if (!saved1.ok) return;
    state = saved1.state;

    // ディープコピー保護: 元オブジェクト変更が保存済みレシピに干渉しない
    levels1.rgb.inputBlack = 99;
    hsl1.blue.saturation = -99;
    expect(state.recipes[0].levels.rgb.inputBlack).toBe(12);
    expect(state.recipes[0].hsl.blue.saturation).toBe(24);

    // 負の検証: 重複名（前後空白・大小差含む）拒否
    const dup = savePhotoLevelsHslRecipe(state, {
      name: "  白背景くっきり  ",
      levels: createDefaultLevelsState(),
      hsl: createDefaultHslMixerState(),
    });
    expect(dup.ok).toBe(false);

    const saved2 = savePhotoLevelsHslRecipe(state, {
      name: "ポートレート肌色",
      memo: "オレンジ彩度控えめ",
      levels: createDefaultLevelsState(),
      hsl: makeVividHsl(),
    });
    expect(saved2.ok).toBe(true);
    if (!saved2.ok) return;
    state = saved2.state;

    // お気に入り固定の先頭優先表示 & 検索
    state = togglePhotoLevelsHslFavorite(state, saved1.recipe.id);
    const ordered = filterAndSortPhotoLevelsHslRecipes(state, "", false);
    expect(ordered[0].id).toBe(saved1.recipe.id);
    expect(filterAndSortPhotoLevelsHslRecipes(state, "肌色", false).map((r) => r.name)).toEqual([
      "ポートレート肌色",
    ]);
    expect(filterAndSortPhotoLevelsHslRecipes(state, "", true).map((r) => r.name)).toEqual([
      "白背景くっきり",
    ]);

    // 孤立お気に入り ID は集計から除外
    const withOrphan = { ...state, favoriteIds: [...state.favoriteIds, "plh_orphan_deleted"] };
    expect(countActivePhotoLevelsHslFavorites(withOrphan)).toBe(1);

    // 永続化・再読込・削除
    savePhotoLevelsHslRecipeState(withOrphan, storage);
    const reloaded = loadPhotoLevelsHslRecipeState(storage);
    expect(reloaded.recipes).toHaveLength(2);
    expect(reloaded.favoriteIds).toEqual([saved1.recipe.id]);

    const afterDelete = deletePhotoLevelsHslRecipe(reloaded, saved1.recipe.id);
    expect(afterDelete.recipes).toHaveLength(1);
    expect(afterDelete.favoriteIds).toEqual([]);

    // 破損ストレージ時の安全復旧
    const corrupt = makeMemoryStorage();
    corrupt.setItem(PHOTO_LEVELS_HSL_RECIPES_STORAGE_KEY, "{broken json");
    corrupt.setItem(PHOTO_LEVELS_HSL_FAVORITES_STORAGE_KEY, "not-an-array");
    expect(loadPhotoLevelsHslRecipeState(corrupt)).toEqual({ recipes: [], favoriteIds: [] });
  });

  it("シナリオ3: 共有クリップボードのコピー・貼付・ディープコピー分離・購読通知", () => {
    expect(hasLevelsHslClipboard()).toBe(false);
    expect(getLevelsHslClipboard()).toBeNull();

    const listener = vi.fn();
    const unsub = subscribeLevelsHslClipboard(listener);

    const src = { levels: makeWarmLevels(), hsl: makeVividHsl() };
    copyLevelsHslToClipboard(src);
    expect(hasLevelsHslClipboard()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    // コピー元の破壊的変更がクリップボードへ漏れない
    src.levels.r.gamma = 3.5;
    src.hsl.red.hue = 150;
    const pasted = getLevelsHslClipboard();
    expect(pasted?.levels.r.gamma).toBe(1.08);
    expect(pasted?.hsl.red.hue).toBe(-6);

    // 取得結果の破壊的変更もクリップボード本体へ漏れない
    if (pasted) pasted.levels.rgb.outputWhite = 10;
    expect(getLevelsHslClipboard()?.levels.rgb.outputWhite).toBe(252);

    clearLevelsHslClipboard();
    expect(hasLevelsHslClipboard()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    unsub();
  });

  it("シナリオ4: A/B 差異項目カウントと専用 Undo/Redo 履歴（無変化抑止・上限40・空ガード）", () => {
    const baseSnap = { levels: createDefaultLevelsState(), hsl: createDefaultHslMixerState() };
    const editedSnap = { levels: makeWarmLevels(), hsl: makeVividHsl() };

    // rgb: 5項目, r: 3項目, b: 2項目 + hsl master(3), red(3), orange(3), blue(3) = 22項目
    expect(countLevelsHslDiffItems(baseSnap, baseSnap)).toBe(0);
    expect(countLevelsHslDiffItems(baseSnap, editedSnap)).toBe(22);

    // 空履歴ガード
    let hist = createLevelsHslHistory();
    expect(undoLevelsHslHistory(hist, baseSnap).snapshot).toBeNull();
    expect(redoLevelsHslHistory(hist, baseSnap).snapshot).toBeNull();

    // 無変化記録抑止
    hist = recordLevelsHslHistory(hist, baseSnap, baseSnap);
    expect(hist.past).toHaveLength(0);

    // 記録 → Undo → Redo
    hist = recordLevelsHslHistory(hist, baseSnap, editedSnap);
    expect(hist.past).toHaveLength(1);
    const undone = undoLevelsHslHistory(hist, editedSnap);
    expect(undone.snapshot).toEqual(baseSnap);
    expect(undone.history.future).toHaveLength(1);
    const redone = redoLevelsHslHistory(undone.history, baseSnap);
    expect(redone.snapshot).toEqual(editedSnap);

    // 上限 40 件トリム
    let capped = createLevelsHslHistory();
    for (let i = 1; i <= MAX_LEVELS_HSL_HISTORY + 10; i += 1) {
      const prev = {
        levels: {
          ...createDefaultLevelsState(),
          rgb: { ...createDefaultLevelsChannel(), inputBlack: i - 1 },
        },
        hsl: createDefaultHslMixerState(),
      };
      const next = {
        levels: {
          ...createDefaultLevelsState(),
          rgb: { ...createDefaultLevelsChannel(), inputBlack: i },
        },
        hsl: createDefaultHslMixerState(),
      };
      capped = recordLevelsHslHistory(capped, prev, next);
    }
    expect(capped.past).toHaveLength(MAX_LEVELS_HSL_HISTORY);
  });

  it("シナリオ5: JSON パック書出/取込往復・内部 ID 排除・重複 3 方針・境界クランプ・破損防御", () => {
    // 0 件書出ガード
    expect(exportPhotoLevelsHslPackJson([]).ok).toBe(false);

    let state = createEmptyPhotoLevelsHslRecipeState();
    const s1 = savePhotoLevelsHslRecipe(state, {
      name: "夕景トーン",
      memo: "暖色強化",
      levels: makeWarmLevels(),
      hsl: makeVividHsl(),
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;
    state = togglePhotoLevelsHslFavorite(s1.state, s1.recipe.id);

    const exported = exportPhotoLevelsHslPackJson(state.recipes);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.json).not.toContain("plh_");
    const parsedPack = JSON.parse(exported.json) as { format: string; version: number };
    expect(parsedPack.format).toBe(PHOTO_LEVELS_HSL_PACK_FORMAT);
    expect(parsedPack.version).toBe(PHOTO_LEVELS_HSL_PACK_VERSION);

    // 空状態への往復復元
    const importedFresh = importPhotoLevelsHslPackJson(
      createEmptyPhotoLevelsHslRecipeState(),
      exported.json,
      "skip",
    );
    expect(importedFresh.ok).toBe(true);
    expect(importedFresh.added).toBe(1);
    expect(importedFresh.state.recipes[0].levels).toEqual(makeWarmLevels());
    expect(importedFresh.state.recipes[0].hsl).toEqual(makeVividHsl());

    // 重複 skip / rename / overwrite（overwrite でお気に入り維持）
    const skipRes = importPhotoLevelsHslPackJson(state, exported.json, "skip");
    expect(skipRes.skipped).toBe(1);
    expect(skipRes.state.recipes).toHaveLength(1);

    const renameRes = importPhotoLevelsHslPackJson(state, exported.json, "rename");
    expect(renameRes.added).toBe(1);
    expect(renameRes.state.recipes.map((r) => r.name)).toContain("夕景トーン (2)");

    const overwritePack = JSON.stringify({
      format: PHOTO_LEVELS_HSL_PACK_FORMAT,
      version: 1,
      recipes: [
        {
          name: "夕景トーン",
          memo: "更新メモ",
          levels: {
            rgb: {
              inputBlack: 200,
              gamma: 99,
              inputWhite: 100,
              outputBlack: -50,
              outputWhite: 999,
            },
          },
          hsl: {
            red: { hue: 999, saturation: -500, lightness: 300 },
          },
        },
        { name: "", levels: {}, hsl: {} },
        "bad-entry",
      ],
    });
    const overwriteRes = importPhotoLevelsHslPackJson(state, overwritePack, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(1);
    expect(overwriteRes.rejected).toBe(2);
    // お気に入り ID 維持
    expect(overwriteRes.state.favoriteIds).toEqual([s1.recipe.id]);
    expect(overwriteRes.state.recipes[0].memo).toBe("更新メモ");
    // 境界サニタイズ: inputWhite >= inputBlack + 2, gamma <= 9.99, HSL 範囲内
    const clampedCh = overwriteRes.state.recipes[0].levels.rgb;
    expect(clampedCh.inputWhite).toBeGreaterThanOrEqual(clampedCh.inputBlack + 2);
    expect(clampedCh.gamma).toBe(9.99);
    expect(clampedCh.outputBlack).toBe(0);
    expect(clampedCh.outputWhite).toBe(255);
    expect(overwriteRes.state.recipes[0].hsl.red).toEqual({
      hue: 180,
      saturation: -100,
      lightness: 100,
    });

    // 単体境界サニタイズ確認
    expect(sanitizeLevelsChannel({ inputBlack: 254, inputWhite: 1, gamma: -3 }).inputWhite).toBe(2);
    expect(sanitizeHslBand({ hue: Number.NaN, saturation: 200, lightness: -200 })).toEqual({
      hue: 0,
      saturation: 100,
      lightness: -100,
    });

    // 破損 JSON 防御
    expect(importPhotoLevelsHslPackJson(state, "{not-json", "skip").ok).toBe(false);
    expect(importPhotoLevelsHslPackJson(state, "[]", "skip").ok).toBe(false);
    expect(importPhotoLevelsHslPackJson(state, "{}", "skip").ok).toBe(false);
  });

  it("シナリオ6: SSR 描画品質・<10px文字ゼロ・opacity-55ゼロ・内部ID非露出・非干渉確認", () => {
    const storage = makeMemoryStorage();
    const seeded = savePhotoLevelsHslRecipe(createEmptyPhotoLevelsHslRecipeState(), {
      name: "確認用レシピ",
      memo: "非露出チェック",
      levels: makeWarmLevels(),
      hsl: makeVividHsl(),
    });
    expect(seeded.ok).toBe(true);
    if (seeded.ok) savePhotoLevelsHslRecipeState(seeded.state, storage);

    for (const disabled of [false, true]) {
      const html = renderToStaticMarkup(
        createElement(PhotoLevelsHslPanel, {
          disabled,
          defaultRecipesOpen: true,
          defaultShareOpen: true,
          recipeStorage: storage,
        }),
      );
      const visibleText = html.replace(/<[^>]+>/g, " ");
      expect(html).not.toMatch(/text-\[(?:8|9|9\.5)px\]/);
      expect(html).not.toContain("opacity-55");
      expect(html).not.toMatch(/disabled:opacity-(?:30|35|40|45|50)\b/);
      expect(visibleText).not.toContain("plh_");
      expect(visibleText).not.toContain("shitateya-photo-levels-hsl-recipes");
      // 隠し file input 自体は disabled 属性を持たない
      const fileInputTag = html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? "";
      expect(fileInputTag).not.toContain("disabled");
    }

    // ストアファイル内に直書き hex 色を残さない
    const storeSrc = readSrc("src/features/inspector/photoLevelsHslPresetStore.ts");
    expect(storeSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
