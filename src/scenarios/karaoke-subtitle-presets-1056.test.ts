import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { KaraokeSubtitlePanel } from "../features/timeline/KaraokeSubtitlePanel";
import { createDefaultKaraokeSubtitleConfig } from "../features/timeline/karaokeSubtitleEngine";
import {
  BUILTIN_KARAOKE_RECIPES,
  countKaraokeParamDiffs,
  createKaraokeHistory,
  createKaraokeRecipe,
  DEFAULT_KARAOKE_STYLE_PARAMS,
  deleteKaraokeRecipe,
  filterAndSortKaraokeRecipes,
  findKaraokeSensitiveLeaks,
  formatKaraokeCsv,
  formatKaraokeJsonPack,
  formatKaraokeMarkdown,
  importKaraokeJsonPack,
  KARAOKE_CLIPBOARD_STORAGE_KEY,
  KARAOKE_FAVORITES_STORAGE_KEY,
  KARAOKE_PACK_FORMAT,
  KARAOKE_RECIPES_STORAGE_KEY,
  loadCustomKaraokeRecipes,
  loadFavoriteKaraokeRecipeIds,
  loadKaraokeClipboard,
  MAX_KARAOKE_HISTORY,
  pushKaraokeHistory,
  redoKaraokeHistory,
  saveCustomKaraokeRecipes,
  saveFavoriteKaraokeRecipeIds,
  saveKaraokeClipboard,
  toggleFavoriteKaraokeRecipe,
  undoKaraokeHistory,
} from "../features/timeline/karaokeSubtitlePresetStore";

const memoryStorage = new Map<string, string>();
const mockLocalStorage: Storage = {
  get length() {
    return memoryStorage.size;
  },
  clear() {
    memoryStorage.clear();
  },
  getItem(key: string) {
    return memoryStorage.get(key) ?? null;
  },
  key(index: number) {
    return [...memoryStorage.keys()][index] ?? null;
  },
  removeItem(key: string) {
    memoryStorage.delete(key);
  },
  setItem(key: string, value: string) {
    memoryStorage.set(key, value);
  },
};

function withMockWindow(fn: () => void): void {
  const prev = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: mockLocalStorage },
  });
  try {
    fn();
  } finally {
    if (prev === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", { configurable: true, value: prev });
    }
  }
}

describe("Issue #1056: カラオケ字幕 独自スタイルレシピ・流用・2案比較・履歴・3形式共有", () => {
  beforeEach(() => {
    memoryStorage.clear();
  });

  it("S1: 独自スタイルレシピの保存・メモ・★先頭固定・検索・永続化復旧・削除・既定6種保護", () => {
    withMockWindow(() => {
      expect(BUILTIN_KARAOKE_RECIPES).toHaveLength(6);

      // 空白のみ・既定同名ガード
      expect(createKaraokeRecipe([], { name: "  ", params: DEFAULT_KARAOKE_STYLE_PARAMS }).ok).toBe(
        false,
      );
      expect(
        createKaraokeRecipe([], {
          name: BUILTIN_KARAOKE_RECIPES[0].name,
          params: DEFAULT_KARAOKE_STYLE_PARAMS,
        }).ok,
      ).toBe(false);

      const r1 = createKaraokeRecipe([], {
        name: "MVサビ赤ネオン",
        memo: "赤帯に黄文字で高視認",
        params: {
          karaokeMode: "char",
          activeHighlightColor: "#fde047",
          activePillColor: "#dc2626",
          passedColor: "#ffffff",
          activePillOpacity: 0.92,
          unreachedOpacity: 0.55,
          activeScale: 1.12,
        },
      });
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;

      const r2 = createKaraokeRecipe(r1.recipes, {
        name: "トーク青帯",
        memo: "解説番組向けの落ち着いた配色",
        params: {
          karaokeMode: "word",
          activeHighlightColor: "#f8fafc",
          activePillColor: "#1d4ed8",
          passedColor: "#cbd5e1",
          activePillOpacity: 0.85,
          unreachedOpacity: 0.65,
          activeScale: 1.04,
        },
      });
      expect(r2.ok).toBe(true);
      if (!r2.ok) return;

      saveCustomKaraokeRecipes(r2.recipes);
      const favs = toggleFavoriteKaraokeRecipe([], r1.recipe.id);
      saveFavoriteKaraokeRecipeIds(favs);

      // 重複名ガード
      expect(
        createKaraokeRecipe(r2.recipes, {
          name: "MVサビ赤ネオン",
          params: DEFAULT_KARAOKE_STYLE_PARAMS,
        }).ok,
      ).toBe(false);

      const loaded = loadCustomKaraokeRecipes();
      const loadedFavs = loadFavoriteKaraokeRecipeIds();
      expect(loaded).toHaveLength(2);
      expect(filterAndSortKaraokeRecipes(loaded, loadedFavs, "").items[0].id).toBe(r1.recipe.id);

      const hit = filterAndSortKaraokeRecipes(loaded, loadedFavs, "落ち着い");
      expect(hit.items).toHaveLength(1);
      expect(hit.items[0].name).toBe("トーク青帯");

      const empty = filterAndSortKaraokeRecipes(loaded, loadedFavs, "該当なしxyz");
      expect(empty.items).toHaveLength(0);
      expect(empty.totalCount).toBe(8);

      // 既定 6 種はすべて削除保護
      for (const b of BUILTIN_KARAOKE_RECIPES) {
        expect(deleteKaraokeRecipe(loaded, b.id).ok).toBe(false);
      }
      const del = deleteKaraokeRecipe(loaded, r2.recipe.id);
      expect(del.ok).toBe(true);
      if (del.ok) expect(del.recipes).toHaveLength(1);

      // 破損データからの安全復旧
      mockLocalStorage.setItem(KARAOKE_RECIPES_STORAGE_KEY, "{broken");
      mockLocalStorage.setItem(KARAOKE_FAVORITES_STORAGE_KEY, "bad");
      expect(loadCustomKaraokeRecipes()).toEqual([]);
      expect(loadFavoriteKaraokeRecipeIds()).toEqual([]);
    });
  });

  it("S2: コピー貼付・2案A/B差分項目数・専用Undo/Redo（50段階上限・無変更除外・Redoクリア）", () => {
    withMockWindow(() => {
      expect(loadKaraokeClipboard()).toBeNull();
      saveKaraokeClipboard({
        ...DEFAULT_KARAOKE_STYLE_PARAMS,
        karaokeMode: "sweep",
        activeHighlightColor: "#38bdf8",
      });
      expect(loadKaraokeClipboard()?.karaokeMode).toBe("sweep");
      mockLocalStorage.setItem(KARAOKE_CLIPBOARD_STORAGE_KEY, "{corrupt");
      expect(loadKaraokeClipboard()).toBeNull();
    });

    let hist = createKaraokeHistory(DEFAULT_KARAOKE_STYLE_PARAMS);
    expect(undoKaraokeHistory(hist)).toBe(hist);
    expect(redoKaraokeHistory(hist)).toBe(hist);

    hist = pushKaraokeHistory(hist, DEFAULT_KARAOKE_STYLE_PARAMS);
    expect(hist.past).toHaveLength(0);

    for (let i = 1; i <= 55; i += 1) {
      hist = pushKaraokeHistory(hist, {
        ...DEFAULT_KARAOKE_STYLE_PARAMS,
        activePillOpacity: Number(((i % 100) / 100).toFixed(2)),
        activeScale: Number((1 + (i % 25) / 100).toFixed(2)),
      });
    }
    expect(hist.past.length).toBeLessThanOrEqual(MAX_KARAOKE_HISTORY);

    const head = hist.present;
    hist = undoKaraokeHistory(hist);
    expect(hist.future).toHaveLength(1);
    const undone = hist.present;
    hist = redoKaraokeHistory(hist);
    expect(hist.present).toEqual(head);
    hist = undoKaraokeHistory(hist);
    hist = pushKaraokeHistory(hist, { ...undone, karaokeMode: "char" });
    expect(hist.future).toHaveLength(0);

    const a = DEFAULT_KARAOKE_STYLE_PARAMS;
    const b = {
      ...a,
      karaokeMode: "sweep" as const,
      activeHighlightColor: "#22c55e",
      activePillOpacity: 0.4,
    };
    expect(countKaraokeParamDiffs(a, a)).toBe(0);
    expect(countKaraokeParamDiffs(a, b)).toBe(3);
    expect(countKaraokeParamDiffs(null, b)).toBe(0);
  });

  it("S3: 3形式書出（MD / BOM+数式防御CSV / 0件防御JSON）・リークゼロ・重複3方針とサニタイズ", () => {
    expect(formatKaraokeJsonPack([]).ok).toBe(false);

    const created = createKaraokeRecipe([], {
      name: "=SUM(1,2)赤帯",
      memo: "@cmd|test",
      params: {
        karaokeMode: "word",
        activeHighlightColor: "#fde047",
        activePillColor: "#dc2626",
        passedColor: "#ffffff",
        activePillOpacity: 0.9,
        unreachedOpacity: 0.6,
        activeScale: 1.08,
      },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const payload = {
      params: DEFAULT_KARAOKE_STYLE_PARAMS,
      customRecipes: created.recipes,
      cueName: "cue_secret_01 /home/tester/lyrics.srt",
    };

    const md = formatKaraokeMarkdown(payload);
    expect(md).toContain("カラオケ字幕 スタイル仕様表");
    expect(findKaraokeSensitiveLeaks(md)).toEqual([]);

    const csv = formatKaraokeCsv(payload);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,2)赤帯"');
    expect(csv).toContain('"\'@cmd|test"');
    expect(findKaraokeSensitiveLeaks(csv)).toEqual([]);

    const jsonRes = formatKaraokeJsonPack(created.recipes, [created.recipe.id]);
    expect(jsonRes.ok).toBe(true);
    if (!jsonRes.ok) return;
    expect(findKaraokeSensitiveLeaks(jsonRes.text)).toEqual([]);

    expect(importKaraokeJsonPack("{bad", created.recipes, [], "skip").ok).toBe(false);
    expect(
      importKaraokeJsonPack(JSON.stringify({ format: "unknown", recipes: [] }), [], [], "skip").ok,
    ).toBe(false);

    const incoming = JSON.stringify({
      format: KARAOKE_PACK_FORMAT,
      version: 1,
      recipes: [
        {
          name: "=SUM(1,2)赤帯",
          memo: "更新メモ\u0000\u0007",
          karaokeMode: "invalid_mode",
          activeHighlightColor: "#GGGGGG",
          activePillColor: "#0f0",
          passedColor: "not-a-color",
          activePillOpacity: 5,
          unreachedOpacity: Number.NaN,
          activeScale: 3,
          favorite: true,
        },
        {
          name: BUILTIN_KARAOKE_RECIPES[0].name,
          memo: "既定保護テスト",
          karaokeMode: "char",
          activeHighlightColor: "#111111",
          activePillColor: "#222222",
          passedColor: "#333333",
          activePillOpacity: 0.5,
          unreachedOpacity: 0.5,
          activeScale: 1.05,
        },
      ],
    });

    const skipRes = importKaraokeJsonPack(incoming, created.recipes, [], "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.builtinProtectedCount).toBe(1);
    expect(skipRes.sanitizedCount).toBeGreaterThanOrEqual(5);

    const overwriteRes = importKaraokeJsonPack(incoming, created.recipes, [], "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwrittenCount).toBe(1);
    const updated = overwriteRes.recipes.find((r) => r.name === "=SUM(1,2)赤帯");
    expect(updated?.params.karaokeMode).toBe("word");
    expect(updated?.params.activeHighlightColor).toBe("#ffdf40");
    expect(updated?.params.activePillColor).toBe("#00ff00");
    expect(updated?.params.activePillOpacity).toBe(1);
    expect(updated?.params.activeScale).toBe(1.25);
    expect(updated?.memo).toBe("更新メモ");

    const renameRes = importKaraokeJsonPack(incoming, created.recipes, [], "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(1);
    expect(renameRes.recipes).toHaveLength(2);
  });

  it("S4: SSR 安全性・裸 hover:brightness 撤去・text-muted 撤去・閉時の重複時ラベル0件", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    delete (globalThis as { window?: unknown }).window;
    let html = "";
    try {
      html = renderToStaticMarkup(
        createElement(KaraokeSubtitlePanel, {
          config: createDefaultKaraokeSubtitleConfig(),
          selectedCue: null,
          cueCount: 0,
          playheadMs: 0,
          onSelectPreset: () => {},
          onPatchConfig: () => {},
          onApplyToSelected: () => {},
          onApplyToAll: () => {},
          onReset: () => {},
        }),
      );
    } finally {
      if (prevWindow !== undefined) {
        Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
      }
    }

    expect(html).toContain("karaoke-undo-btn");
    expect(html).toContain("karaoke-ab-diff-badge");
    expect(html).not.toContain("重複時");

    const src = readFileSync(
      resolve(process.cwd(), "src/features/timeline/KaraokeSubtitlePanel.tsx"),
      "utf-8",
    );
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toContain("--tone-red-");
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src).toContain("--btn-danger-bg");
    expect(src).toContain("--btn-danger-border");
    expect(src).toContain("--btn-danger-fg");
  });
});
