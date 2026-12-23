import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PenCutoutPanel } from "../features/photo/PenCutoutPanel";
import { createDefaultPenCutoutConfig } from "../features/photo/penCutoutEngine";
import {
  applyPenCutoutParamsToConfig,
  countPenCutoutDiffs,
  createEmptyPenCutoutHistory,
  createEmptyPenCutoutPresetStore,
  deleteCustomPenCutoutRecipe,
  detectPenCutoutSensitiveLeak,
  exportPenCutoutPackJson,
  filterPenCutoutRecipes,
  importPenCutoutPackJson,
  listAllPenCutoutRecipes,
  loadPenCutoutClipboard,
  loadPenCutoutPresetStore,
  PEN_CUTOUT_CLIPBOARD_STORAGE_KEY,
  PEN_CUTOUT_HISTORY_LIMIT,
  PEN_CUTOUT_PACK_FORMAT,
  PEN_CUTOUT_PACK_VERSION,
  PEN_CUTOUT_PRESETS_STORAGE_KEY,
  pushPenCutoutHistory,
  saveCustomPenCutoutRecipe,
  savePenCutoutClipboard,
  stepRedoPenCutoutHistory,
  stepUndoPenCutoutHistory,
  togglePenCutoutRecipeFavorite,
} from "../features/photo/penCutoutPresetStore";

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

describe("Issue #1012: ペン切り抜き画面 独自レシピ・比較・履歴・共有", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = installStorage();
  });

  afterEach(() => {
    storage.clear();
  });

  it("S1: 独自レシピ保存・永続化・検索・お気に入り先頭固定・削除・既定5種保護", () => {
    const initial = loadPenCutoutPresetStore();
    expect(initial.warning).toBeNull();
    const baseList = listAllPenCutoutRecipes(initial);
    expect(baseList).toHaveLength(5);
    expect(baseList.every((item) => item.isBuiltIn)).toBe(true);

    const sampleParams = {
      curveMode: "smooth_bezier" as const,
      invert: false,
      featherPx: 8,
      expandPx: -2,
      closed: true,
      points: [
        { x: 0.5, y: 0.1 },
        { x: 0.85, y: 0.5 },
        { x: 0.5, y: 0.9 },
        { x: 0.15, y: 0.5 },
      ],
    };

    // 負の検証: 空白名・既定同名
    expect(saveCustomPenCutoutRecipe(initial, { label: "   ", params: sampleParams }).ok).toBe(
      false,
    );
    expect(
      saveCustomPenCutoutRecipe(initial, { label: "中央ひし形切り抜き", params: sampleParams }).ok,
    ).toBe(false);

    // 正常保存
    const saved = saveCustomPenCutoutRecipe(initial, {
      label: "EC商品ソフト輪郭",
      memo: "白背景商品の輪郭を2px詰めて柔らかく抜く",
      params: sampleParams,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    // お気に入り先頭固定＋永続化復元
    const favState = togglePenCutoutRecipeFavorite(saved.state, saved.recipe.id);
    const reloaded = loadPenCutoutPresetStore();
    const listAfterReload = listAllPenCutoutRecipes(reloaded);
    expect(listAfterReload[0]?.label).toBe("EC商品ソフト輪郭");
    expect(listAfterReload[0]?.favorite).toBe(true);
    expect(listAfterReload[0]?.params.points).toHaveLength(4);

    // 検索
    expect(filterPenCutoutRecipes(listAfterReload, "EC商品")).toHaveLength(1);
    expect(filterPenCutoutRecipes(listAfterReload, "存在しないキーワード")).toHaveLength(0);

    // 負の検証: 既定5見本はすべて削除不可
    for (const builtIn of listAfterReload.filter((item) => item.isBuiltIn)) {
      expect(deleteCustomPenCutoutRecipe(favState, builtIn.id).ok).toBe(false);
    }

    // 独自レシピ削除
    const delCustom = deleteCustomPenCutoutRecipe(favState, saved.recipe.id);
    expect(delCustom.ok).toBe(true);
    if (delCustom.ok) {
      expect(listAllPenCutoutRecipes(delCustom.state)).toHaveLength(5);
    }

    // 負の検証: 破損 JSON からの安全復旧
    storage.setItem(PEN_CUTOUT_PRESETS_STORAGE_KEY, "{broken-json");
    const recovered = loadPenCutoutPresetStore();
    expect(recovered.customRecipes).toHaveLength(0);
    expect(recovered.warning).toBeTruthy();
  });

  it("S2: 設定コピー/貼付（破損サニタイズ含む）・A/B差分・元画像比較非干渉・50段履歴", () => {
    expect(loadPenCutoutClipboard()).toBeNull();

    // 破損・範囲外クリップボードのサニタイズ
    storage.setItem(
      PEN_CUTOUT_CLIPBOARD_STORAGE_KEY,
      JSON.stringify({
        curveMode: "unknown",
        invert: "nope",
        featherPx: 999,
        expandPx: -999,
        closed: true,
        points: [{ x: 1.5, y: -0.5 }],
      }),
    );
    const sanitizedClip = loadPenCutoutClipboard();
    expect(sanitizedClip).toEqual({
      curveMode: "polygon",
      invert: false,
      featherPx: 40,
      expandPx: -20,
      closed: false,
      points: [{ x: 1, y: 0 }],
    });

    const paramsA = {
      curveMode: "polygon" as const,
      invert: false,
      featherPx: 4,
      expandPx: 0,
      closed: true,
      points: [
        { x: 0.2, y: 0.2 },
        { x: 0.8, y: 0.2 },
        { x: 0.5, y: 0.8 },
      ],
    };
    const paramsB = {
      curveMode: "smooth_bezier" as const,
      invert: true,
      featherPx: 14,
      expandPx: 4,
      closed: true,
      points: [
        { x: 0.2, y: 0.2 },
        { x: 0.8, y: 0.2 },
        { x: 0.5, y: 0.8 },
      ],
    };

    savePenCutoutClipboard(paramsA);
    expect(loadPenCutoutClipboard()).toEqual(paramsA);

    expect(countPenCutoutDiffs(paramsA, paramsA)).toBe(0);
    expect(countPenCutoutDiffs(paramsA, paramsB)).toBe(4);
    expect(countPenCutoutDiffs(paramsA, null)).toBe(0);

    // 適用時に既存の bypassed / enabled に干渉しないこと
    const baseCfg = { ...createDefaultPenCutoutConfig(), bypassed: true, enabled: false };
    const applied = applyPenCutoutParamsToConfig(baseCfg, paramsB);
    expect(applied.bypassed).toBe(true);
    expect(applied.enabled).toBe(false);
    expect(applied.curveMode).toBe("smooth_bezier");
    expect(applied.invert).toBe(true);

    // 履歴上限 50 ステップ & Undo/Redo 双方向 & 分岐破棄
    let history = createEmptyPenCutoutHistory();
    for (let i = 1; i <= PEN_CUTOUT_HISTORY_LIMIT + 10; i += 1) {
      history = pushPenCutoutHistory(history, { ...paramsA, featherPx: i % 40 });
    }
    expect(history.past).toHaveLength(PEN_CUTOUT_HISTORY_LIMIT);

    const undone = stepUndoPenCutoutHistory(history, paramsB);
    expect(undone).not.toBeNull();
    if (!undone) return;
    const redone = stepRedoPenCutoutHistory(undone.history, undone.nextParams);
    expect(redone?.nextParams).toEqual(paramsB);
    expect(pushPenCutoutHistory(undone.history, undone.nextParams).future).toHaveLength(0);
  });

  it("S3: JSON書き出し0件ガード・pen_pt_*等ID非露出・重複3方針・異常値サニタイズ", () => {
    const empty = createEmptyPenCutoutPresetStore();
    expect(exportPenCutoutPackJson(empty.customRecipes).ok).toBe(false);

    const saved = saveCustomPenCutoutRecipe(empty, {
      label: "人物ポートレート抜き",
      memo: "髪の境界ぼかし重視",
      params: {
        curveMode: "smooth_bezier",
        invert: false,
        featherPx: 12,
        expandPx: -1,
        closed: true,
        points: [
          { x: 0.5, y: 0.1 },
          { x: 0.8, y: 0.5 },
          { x: 0.5, y: 0.9 },
          { x: 0.2, y: 0.5 },
        ],
      },
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const exported = exportPenCutoutPackJson(saved.state.customRecipes);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(detectPenCutoutSensitiveLeak(exported.json)).toEqual([]);

    expect(importPenCutoutPackJson(saved.state, "{invalid", "skip").ok).toBe(false);

    const skipRes = importPenCutoutPackJson(saved.state, exported.json, "skip");
    expect(skipRes.ok && skipRes.skippedCount === 1).toBe(true);

    const modifiedPack = JSON.stringify({
      format: PEN_CUTOUT_PACK_FORMAT,
      version: PEN_CUTOUT_PACK_VERSION,
      recipes: [
        {
          name: "人物ポートレート抜き",
          memo: "更新メモ",
          curveMode: "polygon",
          invert: true,
          featherPx: 6,
          expandPx: 3,
          closed: true,
          points: [
            { x: 0.2, y: 0.2 },
            { x: 0.8, y: 0.2 },
            { x: 0.5, y: 0.8 },
          ],
          favorite: true,
        },
        {
          name: "中央ひし形切り抜き",
          memo: "既定保護テスト",
          curveMode: "smooth_bezier",
          invert: true,
          featherPx: 20,
          expandPx: 10,
          closed: true,
          points: [],
          favorite: false,
        },
        {
          name: "範囲外\u0007テスト",
          memo: "異常値",
          curveMode: "bad_mode",
          invert: "yes",
          featherPx: 999,
          expandPx: -999,
          closed: true,
          points: [
            { x: 2, y: -1 },
            { x: Number.NaN, y: 0.5 },
          ],
          favorite: false,
        },
      ],
    });

    const overwriteRes = importPenCutoutPackJson(saved.state, modifiedPack, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    if (!overwriteRes.ok) return;
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.protectedCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1);
    // 既定保護テスト項目（0点 closed=true）＋範囲外テスト項目の計 2 件が安全補正
    expect(overwriteRes.sanitizedCount).toBe(2);

    const sanitizedItem = overwriteRes.state.customRecipes.find((r) => r.label === "範囲外テスト");
    expect(sanitizedItem?.params.curveMode).toBe("polygon");
    expect(sanitizedItem?.params.invert).toBe(false);
    expect(sanitizedItem?.params.featherPx).toBe(40);
    expect(sanitizedItem?.params.expandPx).toBe(-20);
    expect(sanitizedItem?.params.closed).toBe(false);
    expect(sanitizedItem?.params.points).toEqual([{ x: 1, y: 0 }]);

    const renameRes = importPenCutoutPackJson(overwriteRes.state, exported.json, "rename");
    expect(renameRes.ok && renameRes.renamedCount === 1).toBe(true);
  });

  it("S4: SSR レンダリングが安全に完了し、既定状態で重複時ラベルが出ないこと", () => {
    const html = renderToStaticMarkup(
      createElement(PenCutoutPanel, {
        config: createDefaultPenCutoutConfig(),
        layerName: "商品写真",
        editActive: false,
        onChange: () => {},
        onToggleEditActive: () => {},
      }),
    );
    expect(html).toContain("pen-cutout-panel");
    expect(html).toContain("pen-cutout-recipes-toggle-btn");
    expect(html).toContain("pen-cutout-share-toggle-btn");
    expect(html).toContain("差分 0");
    expect(html).not.toContain("重複時");
    expect(html).not.toContain("text-[var(--text-muted)]");
    expect(html).not.toContain("disabled:opacity-45");
    expect(html).not.toContain("text-[9.5px]");
  });
});
