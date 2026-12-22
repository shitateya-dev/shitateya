import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { ActionsMacroPanel } from "../features/presets/ActionsMacroPanel";
import {
  ACTION_MACRO_FAVORITES_STORAGE_KEY,
  appendStepToCustomActionMacro,
  countActiveActionMacroFavorites,
  duplicateActionMacro,
  filterAndSortActionMacros,
  getBuiltInActionMacros,
  loadActionMacroFavorites,
  saveActionMacroFavorites,
  toggleActionMacroFavorite,
  updateCustomActionMacroMeta,
} from "../features/presets/actionsMacroEngine";

function ensureMockLocalStorage(): void {
  const backing = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
}

describe("Issue #599: アクション検索・お気に入り固定・独自アクション編集・プリセット配色統一", () => {
  beforeEach(() => {
    ensureMockLocalStorage();
  });

  it("シナリオ 1: 名前・説明・手順名の検索・お気に入り先頭固定/絞込・永続化・孤立ID除外・破損JSON復旧", () => {
    const builtIns = getBuiltInActionMacros();
    const custom = duplicateActionMacro(builtIns[0], "SNS 配信向け定番");

    // 名前・手順名での検索（0件含む）
    const byStep = filterAndSortActionMacros([...builtIns, custom], {
      category: "all",
      query: "フィルム粒子",
      favoritesOnly: false,
      favoriteIds: [],
    });
    expect(byStep.map((m) => m.id)).toEqual(["action_cinema_film"]);

    const emptyMatch = filterAndSortActionMacros([...builtIns, custom], {
      category: "all",
      query: "存在しない仕上げ",
      favoritesOnly: false,
      favoriteIds: [],
    });
    expect(emptyMatch).toEqual([]);

    // お気に入り先頭固定 & 永続化 & 削除済み孤立IDの件数除外
    let favs = toggleActionMacroFavorite([], "action_short_video_tempo");
    favs = toggleActionMacroFavorite(favs, "deleted_orphan_id");
    saveActionMacroFavorites(favs);
    const loadedFavs = loadActionMacroFavorites();
    expect(loadedFavs).toContain("action_short_video_tempo");
    expect(countActiveActionMacroFavorites([...builtIns, custom], loadedFavs)).toBe(1);

    const pinnedFirst = filterAndSortActionMacros([...builtIns, custom], {
      category: "all",
      query: "",
      favoritesOnly: false,
      favoriteIds: loadedFavs,
    });
    expect(pinnedFirst[0].id).toBe("action_short_video_tempo");

    const favsOnly = filterAndSortActionMacros([...builtIns, custom], {
      category: "all",
      query: "",
      favoritesOnly: true,
      favoriteIds: loadedFavs,
    });
    expect(favsOnly.map((m) => m.id)).toEqual(["action_short_video_tempo"]);

    // 破損 JSON 安全復旧
    localStorage.setItem(ACTION_MACRO_FAVORITES_STORAGE_KEY, "{broken");
    expect(loadActionMacroFavorites()).toEqual([]);
  });

  it("シナリオ 2: 独自アクションの名前・説明編集（空名拒否）と手順後付け追加（重複ID防止・定番保護）", () => {
    const builtIn = getBuiltInActionMacros()[0];
    const custom = duplicateActionMacro(builtIn, "元の名前");

    // 負の検証: 定番アクションの編集・手順追加は保護して拒否
    expect(updateCustomActionMacroMeta(builtIn, "改名試行", "説明")).toMatchObject({
      ok: false,
      reason: "builtin_protected",
    });
    expect(
      appendStepToCustomActionMacro(builtIn, {
        kind: "photo_smart_filter",
        labelJa: "周辺減光",
        params: { amount: -30 },
      }),
    ).toMatchObject({
      ok: false,
      reason: "builtin_protected",
    });

    // 負の検証: 空名拒否
    expect(updateCustomActionMacroMeta(custom, "   ", "新説明")).toMatchObject({
      ok: false,
      reason: "empty_name",
    });

    // 正常改名＆説明更新
    const renamed = updateCustomActionMacroMeta(custom, "  修正後の名前  ", "新説明テキスト");
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.macro.name).toBe("修正後の名前");
    expect(renamed.macro.description).toBe("新説明テキスト");
    expect(custom.name).toBe("元の名前"); // 非破壊

    // 手順後付け追加（重複IDが来ても一意IDを発行）
    const existingStepId = renamed.macro.steps[0].id;
    const appended = appendStepToCustomActionMacro(renamed.macro, {
      id: existingStepId,
      kind: "photo_smart_filter",
      labelJa: "フィルム粒子",
      params: { amount: 20 },
    });
    expect(appended.ok).toBe(true);
    if (!appended.ok) return;
    expect(appended.macro.steps).toHaveLength(renamed.macro.steps.length + 1);
    expect(new Set(appended.macro.steps.map((s) => s.id)).size).toBe(appended.macro.steps.length);
  });

  it("シナリオ 3: プリセット関連 4 ファイルの固定暗色 Tailwind クラス 24 箇所撤廃と新 UI 描画確認", () => {
    const files = [
      "src/features/presets/ActionsMacroPanel.tsx",
      "src/features/presets/SceneCompositionPresetsPanel.tsx",
      "src/features/presets/PresetsBrowserPanel.tsx",
      "src/features/presets/PresetTunerPanel.tsx",
    ];
    for (const rel of files) {
      const source = readFileSync(resolve(process.cwd(), rel), "utf8");
      const matches =
        source.match(
          /(?:bg|text|border|fill)-(?:(?:slate|zinc|neutral|gray|stone|black|white|amber|red|green|blue|emerald|cyan|purple|rose|sky|yellow)-[0-9]+|\[#[0-9a-fA-F]{3,8}\])/g,
        ) ?? [];
      expect(matches, `${rel} に固定色 Tailwind クラスが残っています`).toEqual([]);
    }

    const html = renderToStaticMarkup(createElement(ActionsMacroPanel));
    expect(html).toContain('data-testid="actions-search-input"');
    expect(html).toContain('data-testid="actions-favorites-only-btn"');
    expect(html).toContain('data-testid="actions-match-count"');
    expect(html).toContain('data-testid="actions-favorite-toggle"');
    expect(html).toContain("var(--btn-danger-bg)");
    expect(html).toContain("var(--btn-danger-fg)");
  });
});
