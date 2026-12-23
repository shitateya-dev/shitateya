import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { AutoCutScenePanel } from "../features/timeline/AutoCutScenePanel";
import {
  AUTO_CUT_FAVORITES_STORAGE_KEY,
  AUTO_CUT_PACK_FORMAT,
  AUTO_CUT_RECIPES_STORAGE_KEY,
  BUILTIN_AUTO_CUT_RECIPES,
  countAutoCutParamDiffs,
  createAutoCutHistory,
  createAutoCutRecipe,
  DEFAULT_AUTO_CUT_PRESET_PARAMS,
  deleteAutoCutRecipe,
  filterAndSortAutoCutRecipes,
  findAutoCutSensitiveLeaks,
  formatAutoCutCsv,
  formatAutoCutJsonPack,
  formatAutoCutMarkdown,
  importAutoCutJsonPack,
  loadCustomAutoCutRecipes,
  loadFavoriteAutoCutRecipeIds,
  MAX_AUTO_CUT_HISTORY,
  pushAutoCutHistory,
  redoAutoCutHistory,
  saveCustomAutoCutRecipes,
  saveFavoriteAutoCutRecipeIds,
  toggleFavoriteAutoCutRecipe,
  undoAutoCutHistory,
} from "../features/timeline/autoCutScenePresetStore";
import type { TimelineClipDto_Serialize } from "../generated/bindings";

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
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: prev,
      });
    }
  }
}

function buildMinimalClip(): TimelineClipDto_Serialize {
  return {
    id: "clip_1042_main",
    name: "解説トーク本編",
    sourcePath: "/home/tester/videos/talk_main.mp4",
    startMs: 0,
    durationMs: 12_000,
    sourceInMs: 0,
    opacity: 1,
    scale: 1,
    positionX: 0,
    positionY: 0,
    rotationDeg: 0,
    speed: 1,
    muted: false,
    volume: 1,
    pan: 0,
    fadeInMs: 0,
    fadeOutMs: 0,
    effects: [],
    keyframes: [],
    adjustments: {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      whites: 0,
      blacks: 0,
      saturation: 0,
      vibrance: 0,
      temperature: 0,
      tint: 0,
    },
    transitionIn: null,
    transitionOut: null,
  } as unknown as TimelineClipDto_Serialize;
}

function buildMinimalStudio(): StudioStateController {
  return {
    clientMode: "browser",
    timeline: {
      fps: 30,
      totalDurationMs: 12_000,
      tracks: [{ id: "v1", kind: "video", name: "V1", clips: [buildMinimalClip()] }],
    },
    mediaAssets: [],
    mediaThumbUrls: new Map(),
    selectedTrackId: "v1",
    selectedClipId: "clip_1042_main",
    setPlayheadMs: () => {},
    splitTimelineClip: async () => {},
  } as unknown as StudioStateController;
}

describe("Issue #1042: 無音カット・シーン自動分割 独自検出レシピ・履歴・2案比較・3形式共有", () => {
  beforeEach(() => {
    memoryStorage.clear();
  });

  it("S1: 独自検出レシピの保存・メモ・★先頭固定・検索・永続化復旧・削除・既定保護", () => {
    withMockWindow(() => {
      expect(BUILTIN_AUTO_CUT_RECIPES.length).toBeGreaterThanOrEqual(4);

      // 空白のみ・既定同名ガード
      expect(
        createAutoCutRecipe([], {
          name: "   ",
          params: DEFAULT_AUTO_CUT_PRESET_PARAMS,
        }).ok,
      ).toBe(false);
      expect(
        createAutoCutRecipe([], {
          name: BUILTIN_AUTO_CUT_RECIPES[0].name,
          params: DEFAULT_AUTO_CUT_PRESET_PARAMS,
        }).ok,
      ).toBe(false);

      // 保存＆永続化＆復元
      const r1 = createAutoCutRecipe([], {
        name: "朝活トーク強め",
        memo: "息継ぎを短くカット",
        params: {
          thresholdDb: -28,
          minSilenceMs: 300,
          paddingMs: 60,
          sensitivityPct: 65,
          minShotMs: 500,
        },
      });
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;

      const r2 = createAutoCutRecipe(r1.recipes, {
        name: "対談ゆったり",
        memo: "掛け合いの間を温存",
        params: {
          thresholdDb: -40,
          minSilenceMs: 900,
          paddingMs: 150,
          sensitivityPct: 35,
          minShotMs: 1800,
        },
      });
      expect(r2.ok).toBe(true);
      if (!r2.ok) return;

      saveCustomAutoCutRecipes(r2.recipes);
      const favs = toggleFavoriteAutoCutRecipe([], r1.recipe.id);
      saveFavoriteAutoCutRecipeIds(favs);

      // 重複名ガード
      expect(
        createAutoCutRecipe(r2.recipes, {
          name: "朝活トーク強め",
          params: DEFAULT_AUTO_CUT_PRESET_PARAMS,
        }).ok,
      ).toBe(false);

      const loaded = loadCustomAutoCutRecipes();
      const loadedFavs = loadFavoriteAutoCutRecipeIds();
      expect(loaded).toHaveLength(2);
      expect(loadedFavs).toContain(r1.recipe.id);

      // ★お気に入り先頭固定
      const allView = filterAndSortAutoCutRecipes(loaded, loadedFavs, "");
      expect(allView.items[0].id).toBe(r1.recipe.id);
      expect(allView.totalCount).toBe(BUILTIN_AUTO_CUT_RECIPES.length + 2);

      // 検索（メモ・0件）
      const hitView = filterAndSortAutoCutRecipes(loaded, loadedFavs, "掛け合い");
      expect(hitView.items).toHaveLength(1);
      expect(hitView.items[0].name).toBe("対談ゆったり");
      const emptyView = filterAndSortAutoCutRecipes(loaded, loadedFavs, "存在しない語句xyz");
      expect(emptyView.items).toHaveLength(0);
      expect(emptyView.totalCount).toBe(BUILTIN_AUTO_CUT_RECIPES.length + 2);

      // 既定削除保護＆独自削除
      expect(deleteAutoCutRecipe(loaded, BUILTIN_AUTO_CUT_RECIPES[0].id).ok).toBe(false);
      const del = deleteAutoCutRecipe(loaded, r2.recipe.id);
      expect(del.ok).toBe(true);
      if (del.ok) expect(del.recipes).toHaveLength(1);

      // 破損 JSON からの安全復旧
      mockLocalStorage.setItem(AUTO_CUT_RECIPES_STORAGE_KEY, "{broken json");
      mockLocalStorage.setItem(AUTO_CUT_FAVORITES_STORAGE_KEY, "not-an-array");
      expect(loadCustomAutoCutRecipes()).toEqual([]);
      expect(loadFavoriteAutoCutRecipeIds()).toEqual([]);
    });
  });

  it("S2: 専用 Undo/Redo（最大 50 ステップ・無変更除外・Redo クリア）と A/B 差分項目数", () => {
    let hist = createAutoCutHistory(DEFAULT_AUTO_CUT_PRESET_PARAMS);
    expect(undoAutoCutHistory(hist)).toBe(hist);
    expect(redoAutoCutHistory(hist)).toBe(hist);

    // 無変更は履歴を増やさない
    hist = pushAutoCutHistory(hist, DEFAULT_AUTO_CUT_PRESET_PARAMS);
    expect(hist.past).toHaveLength(0);

    // 55 回変更しても上限 50 ステップに収まる
    for (let i = 1; i <= 55; i += 1) {
      hist = pushAutoCutHistory(hist, {
        ...DEFAULT_AUTO_CUT_PRESET_PARAMS,
        minSilenceMs: 150 + ((i * 50) % 1800),
        thresholdDb: -50 + (i % 40),
      });
    }
    expect(hist.past.length).toBeLessThanOrEqual(MAX_AUTO_CUT_HISTORY);

    const beforeUndo = hist.present;
    hist = undoAutoCutHistory(hist);
    expect(hist.future).toHaveLength(1);
    const undone = hist.present;
    hist = redoAutoCutHistory(hist);
    expect(hist.present).toEqual(beforeUndo);

    // 新規変更で Redo 分岐がクリアされる
    hist = undoAutoCutHistory(hist);
    expect(hist.present).toEqual(undone);
    hist = pushAutoCutHistory(hist, { ...undone, paddingMs: 250 });
    expect(hist.future).toHaveLength(0);

    // A/B 差分項目数
    const slotA = DEFAULT_AUTO_CUT_PRESET_PARAMS;
    const slotB = {
      thresholdDb: -24,
      minSilenceMs: 300,
      paddingMs: slotA.paddingMs,
      sensitivityPct: 80,
      minShotMs: slotA.minShotMs,
    };
    expect(countAutoCutParamDiffs(slotA, slotA)).toBe(0);
    expect(countAutoCutParamDiffs(slotA, slotB)).toBe(3);
    expect(countAutoCutParamDiffs(null, slotB)).toBe(0);
  });

  it("S3: 3形式書出（MD / BOM+数式防御CSV / 0件ガードJSON）・リークゼロ・重複3方針とサニタイズ", () => {
    // 独自 0 件の JSON 書出ガード
    expect(formatAutoCutJsonPack([]).ok).toBe(false);

    const created = createAutoCutRecipe([], {
      name: "=SUM(1,2)朝活",
      memo: "@cmd|test",
      params: {
        thresholdDb: -29,
        minSilenceMs: 350,
        paddingMs: 70,
        sensitivityPct: 70,
        minShotMs: 450,
      },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const payload = {
      params: DEFAULT_AUTO_CUT_PRESET_PARAMS,
      activeMode: "silence" as const,
      clipName: "/home/user/clip_secret_01.mp4",
      clipDurationMs: 12_000,
      silenceSegments: [{ startMs: 1000, endMs: 2500, durationMs: 1500, avgDb: -48.5 }],
      sceneCuts: [{ offsetMs: 3000, confidence: 0.92, enabled: true }],
      customRecipes: created.recipes,
    };

    const md = formatAutoCutMarkdown(payload);
    expect(md).toContain("無音カット・シーン自動分割 指示表");
    expect(md).toContain("無音 1");
    expect(md).toContain("切替 1");
    expect(findAutoCutSensitiveLeaks(md)).toEqual([]);

    const csv = formatAutoCutCsv(payload);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,2)朝活"');
    expect(csv).toContain('"\'@cmd|test"');
    expect(findAutoCutSensitiveLeaks(csv)).toEqual([]);

    const jsonRes = formatAutoCutJsonPack(created.recipes, [created.recipe.id]);
    expect(jsonRes.ok).toBe(true);
    if (!jsonRes.ok) return;
    expect(findAutoCutSensitiveLeaks(jsonRes.text)).toEqual([]);

    // 破損 JSON / 形式違い拒否
    expect(importAutoCutJsonPack("{bad", created.recipes, [], "skip").ok).toBe(false);
    expect(
      importAutoCutJsonPack(JSON.stringify({ format: "unknown", recipes: [] }), [], [], "skip").ok,
    ).toBe(false);

    // 重複ポリシー 3 種（skip / overwrite / rename）＋既定保護＋範囲外/制御文字サニタイズ
    const incoming = JSON.stringify({
      format: AUTO_CUT_PACK_FORMAT,
      version: 1,
      recipes: [
        {
          name: "=SUM(1,2)朝活",
          memo: "更新メモ\u0000\u0007",
          thresholdDb: -999,
          minSilenceMs: 50000,
          paddingMs: Number.NaN,
          sensitivityPct: 120,
          minShotMs: 10,
          favorite: true,
        },
        {
          name: BUILTIN_AUTO_CUT_RECIPES[0].name,
          memo: "既定上書き試行",
          thresholdDb: -20,
          minSilenceMs: 300,
          paddingMs: 50,
          sensitivityPct: 60,
          minShotMs: 400,
        },
      ],
    });

    const skipRes = importAutoCutJsonPack(incoming, created.recipes, [], "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.builtinProtectedCount).toBe(1);
    expect(skipRes.sanitizedCount).toBeGreaterThanOrEqual(4);

    const overwriteRes = importAutoCutJsonPack(incoming, created.recipes, [], "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.builtinProtectedCount).toBe(1);
    const updated = overwriteRes.recipes.find((r) => r.name === "=SUM(1,2)朝活");
    expect(updated?.params.thresholdDb).toBe(-50);
    expect(updated?.params.minSilenceMs).toBe(2000);
    expect(updated?.params.sensitivityPct).toBe(95);
    expect(updated?.params.minShotMs).toBe(250);
    expect(updated?.memo).toBe("更新メモ");

    const renameRes = importAutoCutJsonPack(incoming, created.recipes, [], "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(1);
    expect(renameRes.recipes).toHaveLength(2);
  });

  it("S4: SSR 安全性・トークン規約・閉状態の重複時ラベル0件", () => {
    // window / localStorage 不在での SSR
    const prevWindow = (globalThis as { window?: unknown }).window;
    delete (globalThis as { window?: unknown }).window;
    let html = "";
    try {
      html = renderToStaticMarkup(
        createElement(AutoCutScenePanel, {
          studio: buildMinimalStudio(),
          selectedClip: buildMinimalClip(),
          initialOpen: true,
          initialMode: "silence",
        }),
      );
    } finally {
      if (prevWindow !== undefined) {
        Object.defineProperty(globalThis, "window", { configurable: true, value: prevWindow });
      }
    }

    expect(html).toContain("auto-cut-undo-btn");
    expect(html).toContain("auto-cut-ab-diff-badge");
    expect(html).not.toContain("重複時");

    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/timeline/AutoCutScenePanel.tsx"),
      "utf-8",
    );
    expect(panelSrc).not.toContain("--tone-red-");
    expect(panelSrc).not.toContain("text-[var(--text-muted)]");
    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).toContain("--btn-danger-bg");
    expect(panelSrc).toContain("--btn-danger-border");
    expect(panelSrc).toContain("--btn-danger-fg");
  });
});
