import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SemanticPaintPanel } from "../features/photo/SemanticPaintPanel";
import { createDefaultSemanticPaintProjectState } from "../features/photo/semanticPaintEngine";
import {
  countSemanticPaintDiffs,
  createEmptySemanticPaintPresetStore,
  deleteCustomSemanticPaintRecipe,
  detectSemanticPaintSensitiveLeak,
  exportSemanticPaintCsv,
  exportSemanticPaintMarkdown,
  exportSemanticPaintPackJson,
  extractSemanticPaintParams,
  filterSemanticPaintRecipes,
  importSemanticPaintPackJson,
  listAllSemanticPaintRecipes,
  loadSemanticPaintClipboard,
  loadSemanticPaintPresetStore,
  SEMANTIC_PAINT_CLIPBOARD_STORAGE_KEY,
  SEMANTIC_PAINT_PACK_FORMAT,
  SEMANTIC_PAINT_PACK_VERSION,
  SEMANTIC_PAINT_PRESETS_STORAGE_KEY,
  saveCustomSemanticPaintRecipe,
  saveSemanticPaintClipboard,
  toggleSemanticPaintRecipeFavorite,
} from "../features/photo/semanticPaintPresetStore";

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

describe("Issue #1027: 部位別色見本・隙間閉じ塗り レシピ・比較・3形式共有", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = installStorage();
  });

  afterEach(() => {
    storage.clear();
  });

  it("S1: 独自色指定レシピ保存・永続化・検索・お気に入り先頭固定・削除・既定保護", () => {
    const initial = loadSemanticPaintPresetStore();
    expect(initial.warning).toBeNull();
    const baseList = listAllSemanticPaintRecipes(initial);
    expect(baseList).toHaveLength(4);
    expect(baseList.every((item) => item.isBuiltIn)).toBe(true);

    const sampleParams = extractSemanticPaintParams(createDefaultSemanticPaintProjectState());

    // 負の検証: 空白名・既定同名
    expect(saveCustomSemanticPaintRecipe(initial, { label: "   ", params: sampleParams }).ok).toBe(
      false,
    );
    expect(
      saveCustomSemanticPaintRecipe(initial, { label: "昼・通常仕上げ", params: sampleParams }).ok,
    ).toBe(false);

    // 正常保存
    const saved = saveCustomSemanticPaintRecipe(initial, {
      label: "第3話・雨天コート色",
      memo: "濡れ質感用の彩度抑えめ指定",
      params: sampleParams,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    // お気に入り先頭固定＋永続化復元
    const favState = toggleSemanticPaintRecipeFavorite(saved.state, saved.recipe.id);
    const reloaded = loadSemanticPaintPresetStore();
    const listAfterReload = listAllSemanticPaintRecipes(reloaded);
    expect(listAfterReload[0]?.label).toBe("第3話・雨天コート色");
    expect(listAfterReload[0]?.favorite).toBe(true);
    expect(listAfterReload[0]?.params.swatches).toHaveLength(5);

    // 検索
    expect(filterSemanticPaintRecipes(listAfterReload, "雨天")).toHaveLength(1);
    expect(filterSemanticPaintRecipes(listAfterReload, "存在しない語句")).toHaveLength(0);

    // 負の検証: 既定4パレット削除不可
    for (const builtIn of listAfterReload.filter((item) => item.isBuiltIn)) {
      expect(deleteCustomSemanticPaintRecipe(favState, builtIn.id).ok).toBe(false);
    }

    // 独自レシピ削除
    const delCustom = deleteCustomSemanticPaintRecipe(favState, saved.recipe.id);
    expect(delCustom.ok).toBe(true);
    if (delCustom.ok) {
      expect(listAllSemanticPaintRecipes(delCustom.state)).toHaveLength(4);
    }

    // 負の検証: 破損 JSON 復旧
    storage.setItem(SEMANTIC_PAINT_PRESETS_STORAGE_KEY, "{broken");
    const recovered = loadSemanticPaintPresetStore();
    expect(recovered.customRecipes).toHaveLength(0);
    expect(recovered.warning).toBeTruthy();
  });

  it("S2: 設定コピー/貼付（破損サニタイズ含む）・A/B差分件数", () => {
    expect(loadSemanticPaintClipboard()).toBeNull();

    // 破損・異常クリップボードデータのサニタイズ
    storage.setItem(
      SEMANTIC_PAINT_CLIPBOARD_STORAGE_KEY,
      JSON.stringify({
        gapClosePx: 99,
        expandPx: -5,
        preserveLineArt: "invalid",
        swatches: [
          { group: "主人公", part: "服", hex: "not-a-color" },
          { group: " ", part: "肌", hex: "#FFFFFF" },
        ],
      }),
    );
    expect(loadSemanticPaintClipboard()).toEqual({
      gapClosePx: 12,
      expandPx: 0,
      preserveLineArt: true,
      swatches: [{ group: "主人公", part: "服", hex: "#3B82F6" }],
    });

    const paramsA = {
      gapClosePx: 3,
      expandPx: 1,
      preserveLineArt: true,
      swatches: [
        { group: "主人公", part: "服", hex: "#3B82F6" },
        { group: "主人公", part: "肌", hex: "#F6D5B8" },
      ],
    };
    const paramsB = {
      gapClosePx: 6,
      expandPx: 1,
      preserveLineArt: false,
      swatches: [
        { group: "主人公", part: "服", hex: "#DC2626" },
        { group: "主人公", part: "肌", hex: "#F6D5B8" },
      ],
    };

    saveSemanticPaintClipboard(paramsA);
    expect(loadSemanticPaintClipboard()).toEqual(paramsA);

    expect(countSemanticPaintDiffs(paramsA, paramsA)).toBe(0);
    expect(countSemanticPaintDiffs(paramsA, paramsB)).toBe(3);
    expect(countSemanticPaintDiffs(paramsA, null)).toBe(0);
  });

  it("S3: 3形式（MD/CSV BOM+数式防御/JSON 0件ガード）・ID非露出・重複3方針・異常Hex補正", () => {
    const empty = createEmptySemanticPaintPresetStore();
    expect(exportSemanticPaintPackJson(empty.customRecipes).ok).toBe(false);

    const paramsWithFormula = {
      gapClosePx: 3,
      expandPx: 1,
      preserveLineArt: true,
      swatches: [
        { group: "=SUM(A1)", part: "服", hex: "#3B82F6" },
        { group: "主人公", part: "肌", hex: "#F6D5B8" },
      ],
    };
    const mdRes = exportSemanticPaintMarkdown(paramsWithFormula);
    expect(mdRes.ok).toBe(true);
    if (mdRes.ok) {
      expect(mdRes.text).toContain("# 部位別色指定表");
      expect(detectSemanticPaintSensitiveLeak(mdRes.text)).toEqual([]);
    }

    const csvRes = exportSemanticPaintCsv(paramsWithFormula);
    expect(csvRes.ok).toBe(true);
    if (csvRes.ok) {
      expect(csvRes.text.startsWith("\uFEFF")).toBe(true);
      expect(csvRes.text).toContain("'=SUM(A1)");
      expect(detectSemanticPaintSensitiveLeak(csvRes.text)).toEqual([]);
    }

    const saved = saveCustomSemanticPaintRecipe(empty, {
      label: "夜景メイン色",
      memo: "月光カット統一用",
      params: extractSemanticPaintParams(createDefaultSemanticPaintProjectState()),
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const jsonRes = exportSemanticPaintPackJson(saved.state.customRecipes);
    expect(jsonRes.ok).toBe(true);
    if (!jsonRes.ok) return;
    expect(detectSemanticPaintSensitiveLeak(jsonRes.text)).toEqual([]);

    expect(importSemanticPaintPackJson(saved.state, "{invalid", "skip").ok).toBe(false);
    const skipRes = importSemanticPaintPackJson(saved.state, jsonRes.text, "skip");
    expect(skipRes.ok && skipRes.skippedCount === 1).toBe(true);

    const modifiedPack = JSON.stringify({
      format: SEMANTIC_PAINT_PACK_FORMAT,
      version: SEMANTIC_PAINT_PACK_VERSION,
      recipes: [
        {
          name: "夜景メイン色",
          memo: "更新",
          gapClosePx: 5,
          expandPx: 2,
          preserveLineArt: false,
          swatches: [{ group: "主人公", part: "服", hex: "#1E293B" }],
          favorite: true,
        },
        {
          name: "昼・通常仕上げ",
          memo: "既定保護テスト",
          gapClosePx: 1,
          expandPx: 0,
          preserveLineArt: true,
          swatches: [],
          favorite: false,
        },
        {
          name: "異常\u0007テスト",
          memo: "不正Hex・範囲外",
          gapClosePx: 99,
          expandPx: -99,
          preserveLineArt: "yes",
          swatches: [
            { group: "主人公", part: "髪", hex: "#GGGGGG" },
            { group: "背景", part: "空", hex: "#0f0" },
          ],
          favorite: false,
        },
      ],
    });

    const overwriteRes = importSemanticPaintPackJson(saved.state, modifiedPack, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    if (!overwriteRes.ok) return;
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.protectedCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1);
    expect(overwriteRes.sanitizedCount).toBe(1);

    const sanitizedItem = overwriteRes.state.customRecipes.find((r) => r.label === "異常テスト");
    expect(sanitizedItem?.params.gapClosePx).toBe(12);
    expect(sanitizedItem?.params.expandPx).toBe(0);
    expect(sanitizedItem?.params.preserveLineArt).toBe(true);
    expect(sanitizedItem?.params.swatches).toEqual([
      { group: "主人公", part: "髪", hex: "#3B82F6" },
      { group: "背景", part: "空", hex: "#00FF00" },
    ]);

    const renameRes = importSemanticPaintPackJson(overwriteRes.state, jsonRes.text, "rename");
    expect(renameRes.ok && renameRes.renamedCount === 1).toBe(true);
  });

  it("S4: SSR レンダリングが安全に完了し、既定状態で重複時ラベルや未定義トーンが出ないこと", () => {
    const html = renderToStaticMarkup(
      createElement(SemanticPaintPanel, {
        projectId: "proj-test",
        layerId: "layer-test",
        layerName: "原画A",
      }),
    );
    expect(html).toContain("semantic-paint-panel");
    expect(html).toContain("semantic-paint-recipes-toggle-btn");
    expect(html).toContain("semantic-paint-share-toggle-btn");
    expect(html).toContain("差分 0");
    expect(html).not.toContain("重複時");
    expect(html).not.toContain("tone-red");
    expect(html).not.toContain("text-[var(--text-muted)]");
    expect(html).not.toContain("disabled:opacity-45");
    expect(html).not.toContain("text-[9.5px]");
  });
});
