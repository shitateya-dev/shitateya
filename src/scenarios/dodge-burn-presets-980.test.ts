import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DodgeBurnPanel } from "../features/photo/DodgeBurnPanel";
import { createDefaultLayerDodgeBurnState } from "../features/photo/dodgeBurnEngine";
import {
  countDodgeBurnDiffs,
  createEmptyDodgeBurnHistory,
  createEmptyDodgeBurnPresetStore,
  DODGE_BURN_HISTORY_LIMIT,
  DODGE_BURN_PACK_FORMAT,
  DODGE_BURN_PACK_VERSION,
  DODGE_BURN_PRESETS_STORAGE_KEY,
  deleteCustomDodgeBurnRecipe,
  detectDodgeBurnSensitiveLeak,
  exportDodgeBurnPackJson,
  filterDodgeBurnRecipes,
  importDodgeBurnPackJson,
  listAllDodgeBurnRecipes,
  loadDodgeBurnClipboard,
  loadDodgeBurnPresetStore,
  pushDodgeBurnHistory,
  saveCustomDodgeBurnRecipe,
  saveDodgeBurnClipboard,
  stepRedoDodgeBurnHistory,
  stepUndoDodgeBurnHistory,
  toggleDodgeBurnRecipeFavorite,
} from "../features/photo/dodgeBurnPresetStore";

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

describe("Issue #980: 覆い焼き・焼き込み・スポンジ レシピ・比較・履歴・共有", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = installStorage();
  });

  afterEach(() => {
    storage.clear();
  });

  it("S1: 独自レシピ保存・永続化・検索・お気に入り先頭固定・削除・既定保護", () => {
    const initial = loadDodgeBurnPresetStore();
    expect(initial.warning).toBeNull();
    const baseList = listAllDodgeBurnRecipes(initial);
    expect(baseList.length).toBeGreaterThanOrEqual(4);
    expect(baseList.every((item) => item.isBuiltIn)).toBe(true);

    // 負の検証: 空白のみの名前・既定同名
    const blankRes = saveCustomDodgeBurnRecipe(initial, {
      label: "   ",
      memo: "NG",
      params: {
        mode: "dodge",
        range: "highlights",
        exposurePct: 30,
        radiusPx: 24,
        hardness: 20,
        protectTones: true,
      },
    });
    expect(blankRes.ok).toBe(false);

    const dupBuiltIn = saveCustomDodgeBurnRecipe(initial, {
      label: "肌ハイライト",
      memo: "NG",
      params: {
        mode: "dodge",
        range: "highlights",
        exposurePct: 30,
        radiusPx: 24,
        hardness: 20,
        protectTones: true,
      },
    });
    expect(dupBuiltIn.ok).toBe(false);

    // 正常保存
    const saved = saveCustomDodgeBurnRecipe(initial, {
      label: "瞳キャッチライト",
      memo: "黒目上部に小さく入れる仕上げ",
      params: {
        mode: "dodge",
        range: "highlights",
        exposurePct: 48,
        radiusPx: 14,
        hardness: 65,
        protectTones: true,
      },
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    // お気に入り先頭固定
    const favState = toggleDodgeBurnRecipeFavorite(saved.state, saved.recipe.id);
    const reloaded = loadDodgeBurnPresetStore();
    const listAfterReload = listAllDodgeBurnRecipes(reloaded);
    expect(listAfterReload[0]?.label).toBe("瞳キャッチライト");
    expect(listAfterReload[0]?.favorite).toBe(true);
    expect(listAfterReload[0]?.memo).toContain("黒目上部");

    // 検索
    const found = filterDodgeBurnRecipes(listAfterReload, "キャッチ");
    expect(found).toHaveLength(1);
    expect(filterDodgeBurnRecipes(listAfterReload, "存在しないキーワード")).toHaveLength(0);

    // 負の検証: 既定レシピは削除不可
    const builtIn = listAfterReload.find((item) => item.isBuiltIn);
    expect(builtIn).toBeDefined();
    if (builtIn) {
      const delBuiltIn = deleteCustomDodgeBurnRecipe(favState, builtIn.id);
      expect(delBuiltIn.ok).toBe(false);
    }

    // 独自レシピ削除
    const delCustom = deleteCustomDodgeBurnRecipe(favState, saved.recipe.id);
    expect(delCustom.ok).toBe(true);
    if (delCustom.ok) {
      expect(listAllDodgeBurnRecipes(delCustom.state).every((item) => item.isBuiltIn)).toBe(true);
    }

    // 負の検証: 破損 JSON からの安全復旧
    storage.setItem(DODGE_BURN_PRESETS_STORAGE_KEY, "{broken-json");
    const recovered = loadDodgeBurnPresetStore();
    expect(recovered.customRecipes).toHaveLength(0);
    expect(recovered.warning).toBeTruthy();
  });

  it("S2: 設定コピー/貼付・A/B差分件数・50段双方向Undo/Redo", () => {
    // 未コピー状態
    expect(loadDodgeBurnClipboard()).toBeNull();

    const paramsA = {
      mode: "dodge" as const,
      range: "midtones" as const,
      exposurePct: 35,
      radiusPx: 40,
      hardness: 25,
      protectTones: true,
    };
    const paramsB = {
      mode: "burn" as const,
      range: "shadows" as const,
      exposurePct: 60,
      radiusPx: 40,
      hardness: 25,
      protectTones: false,
    };

    saveDodgeBurnClipboard(paramsA);
    expect(loadDodgeBurnClipboard()).toEqual(paramsA);

    expect(countDodgeBurnDiffs(paramsA, paramsA)).toBe(0);
    expect(countDodgeBurnDiffs(paramsA, paramsB)).toBe(4);
    expect(countDodgeBurnDiffs(paramsA, null)).toBe(0);

    // 履歴上限 50 ステップ & Undo/Redo 双方向
    let history = createEmptyDodgeBurnHistory();
    for (let i = 1; i <= DODGE_BURN_HISTORY_LIMIT + 10; i += 1) {
      history = pushDodgeBurnHistory(history, { ...paramsA, exposurePct: 5 + (i % 90) });
    }
    expect(history.past).toHaveLength(DODGE_BURN_HISTORY_LIMIT);

    const undone = stepUndoDodgeBurnHistory(history, paramsB);
    expect(undone).not.toBeNull();
    if (!undone) return;
    expect(undone.history.future).toHaveLength(1);

    const redone = stepRedoDodgeBurnHistory(undone.history, undone.nextParams);
    expect(redone).not.toBeNull();
    expect(redone?.nextParams).toEqual(paramsB);

    // 過去へ戻した後の新規編集で Redo 側が破棄されること
    const branched = pushDodgeBurnHistory(undone.history, undone.nextParams);
    expect(branched.future).toHaveLength(0);
  });

  it("S3: JSON書き出し0件ガード・内部ID非露出・重複3方針・不正データサニタイズ", () => {
    const empty = createEmptyDodgeBurnPresetStore();
    const emptyExport = exportDodgeBurnPackJson(empty.customRecipes);
    expect(emptyExport.ok).toBe(false);

    const saved = saveCustomDodgeBurnRecipe(empty, {
      label: "衣装コントラスト",
      memo: "襟元や袖の陰影強調",
      params: {
        mode: "burn",
        range: "shadows",
        exposurePct: 42,
        radiusPx: 28,
        hardness: 30,
        protectTones: true,
      },
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const exported = exportDodgeBurnPackJson(saved.state.customRecipes);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(detectDodgeBurnSensitiveLeak(exported.json)).toEqual([]);

    // 負の検証: 破損 JSON
    expect(importDodgeBurnPackJson(saved.state, "{invalid", "skip").ok).toBe(false);

    // 重複ポリシー: skip / overwrite / rename
    const skipRes = importDodgeBurnPackJson(saved.state, exported.json, "skip");
    expect(skipRes.ok && skipRes.skippedCount === 1).toBe(true);

    const modifiedPack = JSON.stringify({
      format: DODGE_BURN_PACK_FORMAT,
      version: DODGE_BURN_PACK_VERSION,
      recipes: [
        {
          name: "衣装コントラスト",
          memo: "更新メモ",
          mode: "sponge_saturate",
          range: "midtones",
          exposurePct: 55,
          radiusPx: 50,
          hardness: 40,
          protectTones: false,
          favorite: true,
        },
        {
          name: "肌ハイライト",
          memo: "既定上書きテスト",
          mode: "burn",
          range: "shadows",
          exposurePct: 90,
          radiusPx: 80,
          hardness: 90,
          protectTones: false,
          favorite: false,
        },
        {
          name: "範囲外\u0007テスト",
          memo: "異常値",
          mode: "unknown_mode",
          range: "unknown_range",
          exposurePct: 999,
          radiusPx: -20,
          hardness: Number.NaN,
          protectTones: "yes",
          favorite: false,
        },
      ],
    });

    const overwriteRes = importDodgeBurnPackJson(saved.state, modifiedPack, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    if (!overwriteRes.ok) return;
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.protectedCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1);
    expect(overwriteRes.sanitizedCount).toBe(1);
    const sanitizedItem = overwriteRes.state.customRecipes.find((r) => r.label === "範囲外テスト");
    expect(sanitizedItem?.params.mode).toBe("dodge");
    expect(sanitizedItem?.params.range).toBe("midtones");
    expect(sanitizedItem?.params.exposurePct).toBe(100);
    expect(sanitizedItem?.params.radiusPx).toBe(8);
    expect(sanitizedItem?.params.hardness).toBe(35);
    expect(sanitizedItem?.params.protectTones).toBe(true);

    const renameRes = importDodgeBurnPackJson(overwriteRes.state, exported.json, "rename");
    expect(renameRes.ok && renameRes.renamedCount === 1).toBe(true);
  });

  it("S4: SSR レンダリングが安全に完了し、既定状態で重複時ラベルが出ないこと", () => {
    const html = renderToStaticMarkup(
      createElement(DodgeBurnPanel, {
        state: createDefaultLayerDodgeBurnState(),
        layerName: "主役キャラ",
        paintActive: false,
        onSetMode: () => {},
        onSetRange: () => {},
        onUpdateBrushParams: () => {},
        onTogglePaintActive: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onUndoLastStroke: () => {},
        onClearStrokes: () => {},
      }),
    );
    expect(html).toContain("dodge-burn-panel");
    expect(html).toContain("dodge-burn-recipes-toggle-btn");
    expect(html).toContain("dodge-burn-share-toggle-btn");
    expect(html).toContain("差分 0");
    expect(html).not.toContain("重複時");
    expect(html).not.toContain("disabled:opacity-45");
    expect(html).not.toContain("text-[9.5px]");

    // Issue #1065: エラー通知 2 箇所が実在 --btn-danger-* を使い、パネル全体で未定義 CSS 変数が 0 件
    const root = resolve(process.cwd());
    const panelSrc = readFileSync(resolve(root, "src/features/photo/DodgeBurnPanel.tsx"), "utf8");
    const themeCss = readFileSync(resolve(root, "src/styles/theme.css"), "utf8");
    expect(panelSrc).not.toContain("--tone-red-");
    expect(
      panelSrc.match(
        /border-\[var\(--btn-danger-border\)\] bg-\[var\(--btn-danger-bg\)\] text-\[var\(--btn-danger-fg\)\]/g,
      )?.length ?? 0,
    ).toBeGreaterThanOrEqual(2);
    const definedVars = new Set(
      Array.from(themeCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (match) => match[1]),
    );
    const usedVars = new Set(
      Array.from(panelSrc.matchAll(/var\((--[a-z0-9-]+)\)/gi), (match) => match[1]),
    );
    expect([...usedVars].filter((name) => !definedVars.has(name))).toEqual([]);
  });
});
