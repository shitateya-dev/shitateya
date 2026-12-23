import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { SmartFiltersPanel } from "../features/inspector/SmartFiltersPanel";
import {
  clearSmartFilterClipboard,
  copySmartFilterStackToClipboard,
  countActiveFavoriteRecipes,
  createSmartFilterHistory,
  deleteSmartFilterRecipe,
  exportSmartFilterRecipePackJson,
  filterAndSortSmartFilterRecipes,
  getSmartFilterClipboard,
  getSmartFilterClipboardCount,
  importSmartFilterRecipePackJson,
  loadSmartFilterRecipeState,
  MAX_SMART_FILTER_HISTORY,
  recordSmartFilterHistory,
  redoSmartFilterHistory,
  SMART_FILTER_FAVORITES_STORAGE_KEY,
  SMART_FILTER_RECIPES_STORAGE_KEY,
  saveSmartFilterRecipe,
  saveSmartFilterRecipeState,
  subscribeSmartFilterClipboard,
  toggleSmartFilterRecipeFavorite,
  undoSmartFilterHistory,
} from "../features/inspector/smartFilterRecipeStore";
import {
  addSmartFilter,
  applySmartFilterStackMode,
  clearSmartFilterStack,
  createEmptySmartFilterStack,
  type SmartFilterStack,
  setAllSmartFiltersEnabled,
  setSmartFilterStackBypass,
  updateSmartFilterEntry,
} from "../features/photo/smartFilterMath";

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
      map.set(key, String(value));
    },
  };
}

function buildSampleCinemaStack(): SmartFilterStack {
  let stack = createEmptySmartFilterStack();
  stack = addSmartFilter(stack, "gradient_map", "src-gm");
  stack = addSmartFilter(stack, "film_grain", "src-fg");
  stack = addSmartFilter(stack, "vignette", "src-vig");
  const gm = stack.filters[0];
  if (gm.kind === "gradient_map") {
    stack = updateSmartFilterEntry(stack, {
      ...gm,
      params: {
        presetId: "custom",
        strength: 75,
        stops: [
          { position: 0, colorHex: "#0b132b" },
          { position: 0.5, colorHex: "#3a506b" },
          { position: 1, colorHex: "#f4a261" },
        ],
      },
    });
  }
  const fg = stack.filters[1];
  if (fg.kind === "film_grain") {
    stack = updateSmartFilterEntry(stack, {
      ...fg,
      enabled: false,
      params: { amount: 42, size: 2.2, monochrome: false, seed: 2026 },
    });
  }
  return stack;
}

describe("Issue #714: スマートフィルター自作レシピ・コピー貼付・一括整理・Undo/Redo・JSON 共有", () => {
  beforeEach(() => {
    clearSmartFilterClipboard();
  });

  it("シナリオ 1: 自作レシピの保存・お気に入り先頭固定/孤立ID除外・検索・置換/追記適用・削除・永続化と破損復旧", () => {
    const storage = createMemoryStorage();
    let state = loadSmartFilterRecipeState(storage);
    expect(state.recipes).toHaveLength(0);

    // 負の検証: 0段スタック / 空名 / 空白のみ名は拒否
    const emptyStack = createEmptySmartFilterStack();
    expect(saveSmartFilterRecipe(state, { name: "空構成", stack: emptyStack }).ok).toBe(false);

    const cinemaStack = buildSampleCinemaStack();
    expect(saveSmartFilterRecipe(state, { name: "   ", stack: cinemaStack }).ok).toBe(false);

    // 1件目保存（メモ付き）
    const savedA = saveSmartFilterRecipe(state, {
      name: "シネマ質感",
      memo: "サムネイル主役向け",
      stack: cinemaStack,
    });
    expect(savedA.ok).toBe(true);
    if (!savedA.ok) return;
    state = savedA.state;

    // 負の検証: 重複名（前後空白・大文字小文字差含む）を拒否
    expect(saveSmartFilterRecipe(state, { name: "  シネマ質感  ", stack: cinemaStack }).ok).toBe(
      false,
    );

    // 2件目保存（網点ポスター）
    let popStack = createEmptySmartFilterStack();
    popStack = addSmartFilter(popStack, "halftone", "src-ht");
    const savedB = saveSmartFilterRecipe(state, {
      name: "Comic Pop",
      memo: "見出し帯用",
      stack: popStack,
    });
    expect(savedB.ok).toBe(true);
    if (!savedB.ok) return;
    state = savedB.state;
    expect(saveSmartFilterRecipe(state, { name: "comic pop", stack: popStack }).ok).toBe(false);

    // お気に入り固定: 2件目をピン留め → 先頭優先
    state = toggleSmartFilterRecipeFavorite(state, savedB.recipe.id);
    expect(countActiveFavoriteRecipes(state)).toBe(1);
    const ordered = filterAndSortSmartFilterRecipes(state, "", false);
    expect(ordered[0]?.name).toBe("Comic Pop");

    // 検索: 名前・メモ・フィルター日本語名で絞り込み
    expect(filterAndSortSmartFilterRecipes(state, "主役向け", false).map((r) => r.name)).toEqual([
      "シネマ質感",
    ]);
    expect(
      filterAndSortSmartFilterRecipes(state, "ハーフトーン", false).map((r) => r.name),
    ).toEqual(["Comic Pop"]);
    expect(filterAndSortSmartFilterRecipes(state, "", true).map((r) => r.name)).toEqual([
      "Comic Pop",
    ]);

    // 永続化 & 再読込（孤立お気に入りID混入時も件数・一覧から除外）
    saveSmartFilterRecipeState(state, storage);
    storage.setItem(
      SMART_FILTER_FAVORITES_STORAGE_KEY,
      JSON.stringify([savedB.recipe.id, "sfr_orphan_deleted"]),
    );
    const reloaded = loadSmartFilterRecipeState(storage);
    expect(reloaded.recipes).toHaveLength(2);
    expect(countActiveFavoriteRecipes(reloaded)).toBe(1);
    expect(reloaded.favoriteIds).toEqual([savedB.recipe.id]);

    // 置換適用 & 追記適用: 段 ID が再採番され、色ストップ等もディープコピーで非干渉
    const targetInitial = addSmartFilter(createEmptySmartFilterStack(), "denoise", "existing-dn");
    const replaced = applySmartFilterStackMode(targetInitial, savedA.recipe.stack, "replace");
    expect(replaced.filters).toHaveLength(3);
    expect(replaced.filters.map((f) => f.id)).not.toEqual(
      savedA.recipe.stack.filters.map((f) => f.id),
    );
    expect(replaced.filters[1]?.enabled).toBe(false);

    // 適用側で色ストップを変更してもレシピ本体は変わらない
    const repGm = replaced.filters[0];
    if (repGm.kind === "gradient_map") {
      const mutableStop = repGm.params.stops[0] as { position: number; colorHex: string };
      mutableStop.colorHex = "#ff0000";
    }
    const savedGm = savedA.recipe.stack.filters[0];
    if (savedGm.kind === "gradient_map") {
      expect(savedGm.params.stops[0]?.colorHex).toBe("#0b132b");
    }

    const appended = applySmartFilterStackMode(targetInitial, savedB.recipe.stack, "append");
    expect(appended.filters).toHaveLength(2);
    expect(appended.filters[0]?.id).toBe("existing-dn");
    expect(appended.filters[1]?.id).not.toBe(savedB.recipe.stack.filters[0]?.id);

    // 削除時にお気に入りからも外れる
    const afterDelete = deleteSmartFilterRecipe(reloaded, savedB.recipe.id);
    expect(afterDelete.recipes).toHaveLength(1);
    expect(countActiveFavoriteRecipes(afterDelete)).toBe(0);

    // 破損ストレージ復旧
    storage.setItem(SMART_FILTER_RECIPES_STORAGE_KEY, "{broken json");
    const recovered = loadSmartFilterRecipeState(storage);
    expect(recovered.recipes).toEqual([]);
    expect(recovered.favoriteIds).toEqual([]);
  });

  it("シナリオ 2: フィルタースタックの一括コピー＆貼付（置換／追記・空ガード・非干渉）", () => {
    let notified = 0;
    const unsubscribe = subscribeSmartFilterClipboard(() => {
      notified += 1;
    });

    // 負の検証: 未コピー状態 & 空スタックコピー拒否
    expect(getSmartFilterClipboard()).toBeNull();
    expect(getSmartFilterClipboardCount()).toBe(0);
    expect(copySmartFilterStackToClipboard(createEmptySmartFilterStack()).ok).toBe(false);

    const source = buildSampleCinemaStack();
    const copyResult = copySmartFilterStackToClipboard(source);
    expect(copyResult).toEqual({ ok: true, count: 3 });
    expect(getSmartFilterClipboardCount()).toBe(3);
    expect(notified).toBeGreaterThanOrEqual(1);

    // コピー元のネスト配列を破壊してもクリップボードは不変
    const srcGm = source.filters[0];
    if (srcGm.kind === "gradient_map") {
      (srcGm.params.stops[0] as { colorHex: string }).colorHex = "#00ff00";
    }
    const clipboardCopy = getSmartFilterClipboard();
    expect(clipboardCopy).not.toBeNull();
    if (!clipboardCopy) return;
    const clipGm = clipboardCopy.filters[0];
    if (clipGm.kind === "gradient_map") {
      expect(clipGm.params.stops[0]?.colorHex).toBe("#0b132b");
    }

    // 別レイヤーへ置換貼付 & 追記貼付（ID 再採番）
    const layerB = addSmartFilter(createEmptySmartFilterStack(), "unsharp_mask", "layerb-usm");
    const pastedAppend = applySmartFilterStackMode(layerB, clipboardCopy, "append");
    expect(pastedAppend.filters).toHaveLength(4);
    expect(pastedAppend.filters[0]?.id).toBe("layerb-usm");
    expect(new Set(pastedAppend.filters.map((f) => f.id)).size).toBe(4);

    const pastedReplace = applySmartFilterStackMode(layerB, clipboardCopy, "replace");
    expect(pastedReplace.filters).toHaveLength(3);
    expect(pastedReplace.filters.map((f) => f.id)).not.toEqual(
      clipboardCopy.filters.map((f) => f.id),
    );

    unsubscribe();
  });

  it("シナリオ 3: 一括操作（全有効／全無効／全消去）と専用 Undo / Redo（無変化抑止・上限・分離）", () => {
    const base = buildSampleCinemaStack();
    let history = createSmartFilterHistory();

    // 空履歴ガード
    expect(undoSmartFilterHistory(history, base).stack).toBeNull();
    expect(redoSmartFilterHistory(history, base).stack).toBeNull();

    // 全有効
    const enabledAll = setAllSmartFiltersEnabled(base, true);
    expect(enabledAll.filters.every((f) => f.enabled)).toBe(true);
    // すでに全有効なら同一参照（無変化）
    expect(setAllSmartFiltersEnabled(enabledAll, true)).toBe(enabledAll);
    history = recordSmartFilterHistory(history, base, enabledAll);
    // 無変化記録は履歴を増やさない
    expect(recordSmartFilterHistory(history, enabledAll, enabledAll)).toBe(history);

    // 全無効
    const disabledAll = setAllSmartFiltersEnabled(enabledAll, false);
    expect(disabledAll.filters.every((f) => !f.enabled)).toBe(true);
    expect(setAllSmartFiltersEnabled(disabledAll, false)).toBe(disabledAll);
    history = recordSmartFilterHistory(history, enabledAll, disabledAll);

    // 全消去
    const cleared = clearSmartFilterStack(disabledAll);
    expect(cleared.filters).toHaveLength(0);
    expect(clearSmartFilterStack(cleared)).toBe(cleared);
    history = recordSmartFilterHistory(history, disabledAll, cleared);

    // Undo x3 で元の混合状態（1段目ON / 2段目OFF / 3段目ON）まで復帰
    const u1 = undoSmartFilterHistory(history, cleared);
    expect(u1.stack?.filters).toHaveLength(3);
    expect(u1.stack?.filters.every((f) => !f.enabled)).toBe(true);
    history = u1.history;

    const u2 = undoSmartFilterHistory(history, u1.stack ?? cleared);
    expect(u2.stack?.filters.every((f) => f.enabled)).toBe(true);
    history = u2.history;

    const u3 = undoSmartFilterHistory(history, u2.stack ?? cleared);
    expect(u3.stack?.filters[1]?.enabled).toBe(false);
    expect(u3.stack?.filters[0]?.enabled).toBe(true);
    history = u3.history;

    // Redo x3 で再び全消去状態へ
    const r1 = redoSmartFilterHistory(history, u3.stack ?? cleared);
    expect(r1.stack?.filters.every((f) => f.enabled)).toBe(true);
    const r2 = redoSmartFilterHistory(r1.history, r1.stack ?? cleared);
    expect(r2.stack?.filters.every((f) => !f.enabled)).toBe(true);
    const r3 = redoSmartFilterHistory(r2.history, r2.stack ?? cleared);
    expect(r3.stack?.filters).toHaveLength(0);

    // 履歴上限テスト
    let capped = createSmartFilterHistory();
    let cur = createEmptySmartFilterStack();
    for (let i = 0; i < MAX_SMART_FILTER_HISTORY + 12; i += 1) {
      const next = addSmartFilter(cur, "denoise", `cap-${i}`);
      capped = recordSmartFilterHistory(capped, cur, next);
      cur = next;
    }
    expect(capped.past.length).toBe(MAX_SMART_FILTER_HISTORY);
  });

  it("シナリオ 4: JSON パック書き出し・往復復元・ID非露出・重複3方針（上書き時お気に入り維持）・サニタイズ", () => {
    const emptyExport = exportSmartFilterRecipePackJson([]);
    expect(emptyExport.ok).toBe(false);

    const cinema = buildSampleCinemaStack();
    let state = loadSmartFilterRecipeState(createMemoryStorage());
    const saved = saveSmartFilterRecipe(state, {
      name: "広告トーン",
      memo: "元メモ",
      stack: cinema,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    state = toggleSmartFilterRecipeFavorite(saved.state, saved.recipe.id);

    // 書き出し JSON に内部レシピ ID / sf_ 段 ID を一切含めない
    const exported = exportSmartFilterRecipePackJson(state.recipes);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.json).not.toContain("sfr_");
    expect(exported.json).not.toContain("sf_");
    expect(exported.json).not.toContain("src-gm");

    // 空状態へ往復復元
    const roundTrip = importSmartFilterRecipePackJson(
      loadSmartFilterRecipeState(createMemoryStorage()),
      exported.json,
      "skip",
    );
    expect(roundTrip.ok).toBe(true);
    expect(roundTrip.added).toBe(1);
    expect(roundTrip.rejected).toBe(0);
    expect(roundTrip.state.recipes[0]?.name).toBe("広告トーン");
    expect(roundTrip.state.recipes[0]?.stack.filters).toHaveLength(3);

    // 負の検証: 破損 JSON / 構造不正
    expect(importSmartFilterRecipePackJson(state, "{invalid", "skip").ok).toBe(false);
    expect(importSmartFilterRecipePackJson(state, '{"recipes":"nope"}', "skip").ok).toBe(false);

    // 重複3モード + 未知種別/不正HEX/範囲外数値サニタイズ
    const mixedPack = JSON.stringify({
      format: "shitateya-smart-filter-recipes",
      version: 1,
      recipes: [
        {
          name: "広告トーン",
          memo: "更新後メモ",
          bypass: true,
          filters: [
            {
              kind: "unsharp_mask",
              enabled: true,
              params: { amount: 99999, radius: -5, threshold: 999 },
            },
            {
              kind: "unknown_filter_xyz",
              enabled: true,
              params: {},
            },
            {
              kind: "halftone",
              enabled: true,
              params: {
                mode: "duotone",
                dotSize: 500,
                angleDeg: -20,
                contrast: 9.9,
                strength: 4,
                darkColorHex: "not-a-color",
                lightColorHex: "#zzz",
              },
            },
          ],
        },
        {
          name: "   ",
          memo: "空名なので除外",
          filters: [{ kind: "denoise", enabled: true, params: { strength: 20 } }],
        },
        {
          name: "未知種別のみ",
          memo: "全段不正なので除外",
          filters: [{ kind: "mystery_blur", enabled: true, params: {} }],
        },
      ],
    });

    // skip
    const skippedRes = importSmartFilterRecipePackJson(state, mixedPack, "skip");
    expect(skippedRes.ok).toBe(true);
    expect(skippedRes.skipped).toBe(1);
    expect(skippedRes.rejected).toBe(2);
    expect(skippedRes.state.recipes[0]?.memo).toBe("元メモ");

    // rename
    const renameRes = importSmartFilterRecipePackJson(state, mixedPack, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.added).toBe(1);
    expect(renameRes.rejected).toBe(2);
    expect(renameRes.state.recipes.some((r) => r.name === "広告トーン (2)")).toBe(true);

    // overwrite: 既存 ID とお気に入り状態を維持し、極端数値・不正 HEX がクランプ/補正される
    const overwriteRes = importSmartFilterRecipePackJson(state, mixedPack, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(1);
    expect(overwriteRes.rejected).toBe(2);
    expect(countActiveFavoriteRecipes(overwriteRes.state)).toBe(1);
    const updated = overwriteRes.state.recipes.find((r) => r.name === "広告トーン");
    expect(updated?.id).toBe(saved.recipe.id);
    expect(updated?.memo).toBe("更新後メモ");
    expect(updated?.stack.filters).toHaveLength(2);
    const usm = updated?.stack.filters[0];
    if (usm?.kind === "unsharp_mask") {
      expect(usm.params.amount).toBe(500);
      expect(usm.params.radius).toBe(0.5);
      expect(usm.params.threshold).toBe(255);
    }
    const ht = updated?.stack.filters[1];
    if (ht?.kind === "halftone") {
      expect(ht.params.dotSize).toBe(20);
      expect(ht.params.angleDeg).toBe(0);
      expect(ht.params.contrast).toBe(2.0);
      expect(ht.params.strength).toBe(1);
      expect(ht.params.darkColorHex).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(ht.params.lightColorHex).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });

  it("シナリオ 5: SmartFiltersPanel SSR 描画の品質・disabled トークン・10px 以上・直書き色禁止・内部 ID 非露出", () => {
    const storage = createMemoryStorage();
    const stack = setSmartFilterStackBypass(buildSampleCinemaStack(), false);
    const saved = saveSmartFilterRecipe(loadSmartFilterRecipeState(storage), {
      name: "シネマ定番",
      memo: "配信サムネ用",
      stack,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    saveSmartFilterRecipeState(
      toggleSmartFilterRecipeFavorite(saved.state, saved.recipe.id),
      storage,
    );

    const html = renderToStaticMarkup(
      createElement(SmartFiltersPanel, {
        stack,
        onChange: () => {},
        layerName: "メインビジュアル",
        defaultRecipesOpen: true,
        defaultShareOpen: true,
        storage,
      }),
    );

    // 新規 UI 要素が存在し、内部 ID が露出しない
    expect(html).toContain('data-testid="smart-filters-bulk-toolbar"');
    expect(html).toContain('data-testid="smart-filters-undo"');
    expect(html).toContain('data-testid="smart-filters-redo"');
    expect(html).toContain('data-testid="smart-filters-copy-stack"');
    expect(html).toContain('data-testid="smart-filters-recipes-section"');
    expect(html).toContain('data-testid="smart-filters-json-drawer"');
    expect(html).toContain("シネマ定番");
    expect(html).not.toContain("sfr_");
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toContain("sfr_");
    expect(visibleText).not.toContain("sf_");
    expect(visibleText).not.toContain("src-gm");

    // 10px 未満フォント・opacity<100 disabled・固定 Tailwind パレット・危険ペアなし
    expect(html).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(html).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(html).not.toMatch(
      /\b(?:bg|text|border|fill)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}\b/,
    );
    expect(html).not.toMatch(/bg-\[var\(--accent-tint\)\][^"]*text-\[var\(--accent-focus\)\]/);

    // disabled 描画で hidden file input に disabled を付けず、他は明示トークンを持つ
    const disabledHtml = renderToStaticMarkup(
      createElement(SmartFiltersPanel, {
        stack,
        disabled: true,
        onChange: () => {},
        defaultRecipesOpen: true,
        defaultShareOpen: true,
        storage,
      }),
    );
    const fileInputTags = disabledHtml.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
    expect(fileInputTags.length).toBeGreaterThanOrEqual(1);
    for (const tag of fileInputTags) {
      expect(tag).not.toContain("disabled");
    }

    // ソースコードにも直書き hex UI 色・固定パレットを追加していない
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/inspector/SmartFiltersPanel.tsx"),
      "utf8",
    );
    const storeSrc = readFileSync(
      resolve(process.cwd(), "src/features/inspector/smartFilterRecipeStore.ts"),
      "utf8",
    );
    expect(panelSrc).not.toMatch(/\b(?:bg|text|border|fill)-\[#[0-9a-fA-F]{3,8}\]/);
    expect(storeSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });
});
