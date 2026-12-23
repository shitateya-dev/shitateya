import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RetouchHealPanel } from "../features/photo/RetouchHealPanel";
import { createDefaultLayerRetouchHealState } from "../features/photo/retouchHealEngine";
import {
  countRetouchHealDiffs,
  createEmptyRetouchHealHistory,
  createEmptyRetouchHealPresetStore,
  deleteCustomRetouchHealRecipe,
  detectRetouchHealSensitiveLeak,
  exportRetouchHealPackJson,
  filterRetouchHealRecipes,
  importRetouchHealPackJson,
  listAllRetouchHealRecipes,
  loadRetouchHealClipboard,
  loadRetouchHealPresetStore,
  pushRetouchHealHistory,
  RETOUCH_HEAL_HISTORY_LIMIT,
  RETOUCH_HEAL_PACK_FORMAT,
  RETOUCH_HEAL_PACK_VERSION,
  RETOUCH_HEAL_PRESETS_STORAGE_KEY,
  saveCustomRetouchHealRecipe,
  saveRetouchHealClipboard,
  stepRedoRetouchHealHistory,
  stepUndoRetouchHealHistory,
  toggleRetouchHealRecipeFavorite,
} from "../features/photo/retouchHealPresetStore";

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function installStorage(): MemoryStorage {
  const storage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
  return storage;
}

describe("Issue #1001: スポット修復・コピースタンプ レシピ・比較・履歴・共有", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = installStorage();
  });

  afterEach(() => {
    storage.clear();
  });

  it("S1: 独自レシピ保存・永続化・検索・お気に入り先頭固定・削除・既定保護", () => {
    const initial = loadRetouchHealPresetStore();
    expect(initial.warning).toBeNull();
    const baseList = listAllRetouchHealRecipes(initial);
    expect(baseList.length).toBeGreaterThanOrEqual(4);
    expect(baseList.every((item) => item.isBuiltIn)).toBe(true);

    // 負の検証: 空白のみの名前・既定同名
    const blankRes = saveCustomRetouchHealRecipe(initial, {
      label: "   ",
      memo: "NG",
      params: {
        activeMode: "spot_heal",
        radiusPx: 20,
        hardness: 50,
        opacity: 90,
        blendStrength: 80,
        aligned: true,
      },
    });
    expect(blankRes.ok).toBe(false);

    const dupBuiltIn = saveCustomRetouchHealRecipe(initial, {
      label: "ゴミ・ほこり除去",
      memo: "NG",
      params: {
        activeMode: "spot_heal",
        radiusPx: 20,
        hardness: 50,
        opacity: 90,
        blendStrength: 80,
        aligned: true,
      },
    });
    expect(dupBuiltIn.ok).toBe(false);

    // 正常保存
    const saved = saveCustomRetouchHealRecipe(initial, {
      label: "糸くず除去",
      memo: "衣装の細い繊維を自然になじませる",
      params: {
        activeMode: "spot_heal",
        radiusPx: 18,
        hardness: 60,
        opacity: 95,
        blendStrength: 88,
        aligned: true,
      },
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    // お気に入り先頭固定
    const favState = toggleRetouchHealRecipeFavorite(saved.state, saved.recipe.id);
    const reloaded = loadRetouchHealPresetStore();
    const listAfterReload = listAllRetouchHealRecipes(reloaded);
    expect(listAfterReload[0]?.label).toBe("糸くず除去");
    expect(listAfterReload[0]?.favorite).toBe(true);
    expect(listAfterReload[0]?.memo).toContain("細い繊維");

    // 検索
    const found = filterRetouchHealRecipes(listAfterReload, "糸くず");
    expect(found).toHaveLength(1);
    expect(filterRetouchHealRecipes(listAfterReload, "存在しないキーワード")).toHaveLength(0);

    // 負の検証: 既定レシピは削除不可
    const builtIn = listAfterReload.find((item) => item.isBuiltIn);
    expect(builtIn).toBeDefined();
    if (builtIn) {
      const delBuiltIn = deleteCustomRetouchHealRecipe(favState, builtIn.id);
      expect(delBuiltIn.ok).toBe(false);
    }

    // 独自レシピ削除
    const delCustom = deleteCustomRetouchHealRecipe(favState, saved.recipe.id);
    expect(delCustom.ok).toBe(true);
    if (delCustom.ok) {
      expect(listAllRetouchHealRecipes(delCustom.state).every((item) => item.isBuiltIn)).toBe(true);
    }

    // 負の検証: 破損 JSON からの安全復旧
    storage.setItem(RETOUCH_HEAL_PRESETS_STORAGE_KEY, "{broken-json");
    const recovered = loadRetouchHealPresetStore();
    expect(recovered.customRecipes).toHaveLength(0);
    expect(recovered.warning).toBeTruthy();
  });

  it("S2: 設定コピー/貼付・A/B差分件数・50段双方向Undo/Redo", () => {
    expect(loadRetouchHealClipboard()).toBeNull();

    const paramsA = {
      activeMode: "spot_heal" as const,
      radiusPx: 28,
      hardness: 65,
      opacity: 100,
      blendStrength: 85,
      aligned: true,
    };
    const paramsB = {
      activeMode: "clone_stamp" as const,
      radiusPx: 16,
      hardness: 65,
      opacity: 80,
      blendStrength: 85,
      aligned: false,
    };

    saveRetouchHealClipboard(paramsA);
    expect(loadRetouchHealClipboard()).toEqual(paramsA);

    expect(countRetouchHealDiffs(paramsA, paramsA)).toBe(0);
    expect(countRetouchHealDiffs(paramsA, paramsB)).toBe(4);
    expect(countRetouchHealDiffs(paramsA, null)).toBe(0);

    let history = createEmptyRetouchHealHistory();
    for (let i = 1; i <= RETOUCH_HEAL_HISTORY_LIMIT + 10; i += 1) {
      history = pushRetouchHealHistory(history, { ...paramsA, radiusPx: 6 + (i % 90) });
    }
    expect(history.past).toHaveLength(RETOUCH_HEAL_HISTORY_LIMIT);

    const undone = stepUndoRetouchHealHistory(history, paramsB);
    expect(undone).not.toBeNull();
    if (!undone) return;
    expect(undone.history.future).toHaveLength(1);

    const redone = stepRedoRetouchHealHistory(undone.history, undone.nextParams);
    expect(redone).not.toBeNull();
    expect(redone?.nextParams).toEqual(paramsB);

    const branched = pushRetouchHealHistory(undone.history, undone.nextParams);
    expect(branched.future).toHaveLength(0);
  });

  it("S3: JSON書き出し0件ガード・内部ID非露出・重複3方針・不正データサニタイズ", () => {
    const empty = createEmptyRetouchHealPresetStore();
    expect(exportRetouchHealPackJson(empty.customRecipes).ok).toBe(false);

    const saved = saveCustomRetouchHealRecipe(empty, {
      label: "背景電線消し",
      memo: "空のグラデーション沿いに複製",
      params: {
        activeMode: "clone_stamp",
        radiusPx: 24,
        hardness: 50,
        opacity: 100,
        blendStrength: 85,
        aligned: true,
      },
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const exported = exportRetouchHealPackJson(saved.state.customRecipes);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(detectRetouchHealSensitiveLeak(exported.json)).toEqual([]);

    expect(importRetouchHealPackJson(saved.state, "{invalid", "skip").ok).toBe(false);

    const skipRes = importRetouchHealPackJson(saved.state, exported.json, "skip");
    expect(skipRes.ok && skipRes.skippedCount === 1).toBe(true);

    const modifiedPack = JSON.stringify({
      format: RETOUCH_HEAL_PACK_FORMAT,
      version: RETOUCH_HEAL_PACK_VERSION,
      recipes: [
        {
          name: "背景電線消し",
          memo: "更新メモ",
          activeMode: "spot_heal",
          radiusPx: 32,
          hardness: 40,
          opacity: 90,
          blendStrength: 75,
          aligned: false,
          favorite: true,
        },
        {
          name: "ゴミ・ほこり除去",
          memo: "既定上書きテスト",
          activeMode: "clone_stamp",
          radiusPx: 99,
          hardness: 99,
          opacity: 99,
          blendStrength: 99,
          aligned: false,
          favorite: false,
        },
        {
          name: "範囲外\u0007テスト",
          memo: "異常値",
          activeMode: "invalid_mode",
          radiusPx: 999,
          hardness: -10,
          opacity: 2,
          blendStrength: Number.NaN,
          aligned: "yes",
          favorite: false,
        },
      ],
    });

    const overwriteRes = importRetouchHealPackJson(saved.state, modifiedPack, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    if (!overwriteRes.ok) return;
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.protectedCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1);
    expect(overwriteRes.sanitizedCount).toBe(1);

    const sanitizedItem = overwriteRes.state.customRecipes.find((r) => r.label === "範囲外テスト");
    expect(sanitizedItem?.params.activeMode).toBe("spot_heal");
    expect(sanitizedItem?.params.radiusPx).toBe(120);
    expect(sanitizedItem?.params.hardness).toBe(0);
    expect(sanitizedItem?.params.opacity).toBe(10);
    expect(sanitizedItem?.params.blendStrength).toBe(85);
    expect(sanitizedItem?.params.aligned).toBe(true);

    const renameRes = importRetouchHealPackJson(overwriteRes.state, exported.json, "rename");
    expect(renameRes.ok && renameRes.renamedCount === 1).toBe(true);
  });

  it("S4: SSR レンダリングが安全に完了し、既定状態で重複時ラベルが出ないこと", () => {
    const html = renderToStaticMarkup(
      createElement(RetouchHealPanel, {
        state: createDefaultLayerRetouchHealState(),
        layerName: "主役写真",
        paintActive: false,
        pickingCloneSource: false,
        onSetMode: () => {},
        onUpdateBrushParams: () => {},
        onTogglePaintActive: () => {},
        onStartPickCloneSource: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onUndoLastStroke: () => {},
        onClearStrokes: () => {},
        onQuickDemoHeal: () => {},
      }),
    );
    expect(html).toContain("retouch-heal-panel");
    expect(html).toContain("retouch-recipes-toggle-btn");
    expect(html).toContain("retouch-share-toggle-btn");
    expect(html).toContain("差分 0");
    expect(html).not.toContain("重複時");
    expect(html).not.toContain("disabled:opacity-45");
    expect(html).not.toContain("text-[9.5px]");
  });
});
