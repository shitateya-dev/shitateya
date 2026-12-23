import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PhotoDetailDehazePanel } from "../features/photo/PhotoDetailDehazePanel";
import {
  createDefaultPhotoDetailDehazeSpec,
  createPhotoDetailSpecFromPreset,
  PHOTO_DETAIL_PRESETS,
} from "../features/photo/photoDetailDehazeEngine";
import {
  arePhotoDetailParamsEqual,
  clearPhotoDetailClipboard,
  copyPhotoDetailParamsToClipboard,
  countPhotoDetailParamsDiff,
  deletePhotoDetailRecipe,
  detectActivePhotoDetailPresetId,
  exportPhotoDetailPackJson,
  extractPhotoDetailParams,
  filterPhotoDetailRecipes,
  importPhotoDetailPackJson,
  loadPhotoDetailRecipes,
  PHOTO_DETAIL_PACK_SCHEMA,
  PHOTO_DETAIL_PRESET_STORAGE_KEY,
  readPhotoDetailParamsFromClipboard,
  savePhotoDetailRecipe,
  togglePhotoDetailFavorite,
} from "../features/photo/photoDetailDehazePresetStore";

function installMemoryStorage(): {
  data: Map<string, string>;
  restore: () => void;
} {
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? (data.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: storage },
  });
  return {
    data,
    restore() {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: previousWindow,
      });
    },
  };
}

describe("Issue #847: 質感・かすみ除去・ノイズ低減の自作レシピ・比較・履歴・共有シナリオ", () => {
  let mem: ReturnType<typeof installMemoryStorage>;

  beforeEach(() => {
    mem = installMemoryStorage();
    clearPhotoDetailClipboard();
  });

  afterEach(() => {
    clearPhotoDetailClipboard();
    mem.restore();
  });

  it("シナリオ 1: 自作8項目レシピ永続化・既定5種予約保護・★先頭固定・検索・削除・破損復旧が動作する", () => {
    const landscape = extractPhotoDetailParams(createPhotoDetailSpecFromPreset("landscape_dehaze"));
    let store = loadPhotoDetailRecipes();

    const reserved = savePhotoDetailRecipe(store, {
      name: PHOTO_DETAIL_PRESETS[0].label,
      note: "上書き試行",
      params: landscape,
    });
    expect(reserved.error).toContain("予約");
    expect(reserved.savedRecipe).toBeNull();

    const first = savePhotoDetailRecipe(store, {
      name: "夕景クリア仕上げ",
      note: "遠景シャープ強め",
      params: { ...landscape, clarity: 42 },
    });
    expect(first.error).toBeNull();
    store = first.nextState;

    const second = savePhotoDetailRecipe(store, {
      name: "夜スナップ低減",
      note: "室内高感度向け",
      params: extractPhotoDetailParams(createPhotoDetailSpecFromPreset("lowlight_denoise")),
    });
    store = second.nextState;

    if (!first.savedRecipe) throw new Error("missing savedRecipe");
    store = togglePhotoDetailFavorite(store, first.savedRecipe.id);
    expect(filterPhotoDetailRecipes(store, "", false)[0]?.name).toBe("夕景クリア仕上げ");
    expect(filterPhotoDetailRecipes(store, "室内", false).map((r) => r.name)).toEqual([
      "夜スナップ低減",
    ]);
    expect(filterPhotoDetailRecipes(store, "", true).map((r) => r.name)).toEqual([
      "夕景クリア仕上げ",
    ]);

    expect(loadPhotoDetailRecipes().recipes).toHaveLength(2);
    mem.data.set(PHOTO_DETAIL_PRESET_STORAGE_KEY, "{broken-json");
    expect(loadPhotoDetailRecipes().recipes).toEqual([]);

    const deleted = deletePhotoDetailRecipe(store, first.savedRecipe.id);
    expect(deleted.recipes).toHaveLength(1);
    expect(deleted.favoriteIds).toEqual([]);
  });

  it("シナリオ 2: 厳密一致による既定5種強調整合・コピー貼付・元画像比較分離・差分算出が成立する", () => {
    const spec = createPhotoDetailSpecFromPreset("landscape_dehaze");
    const core = extractPhotoDetailParams(spec);
    expect(detectActivePhotoDetailPresetId(core)).toBe("landscape_dehaze");

    // 元画像比較フラグ・有効フラグが変わっても8項目コアは同一
    const toggledCore = extractPhotoDetailParams({
      ...spec,
      enabled: false,
      showBeforeOriginal: true,
    });
    expect(arePhotoDetailParamsEqual(core, toggledCore)).toBe(true);

    const edited = { ...core, clarity: 60, sharpenRadius: 2.3 };
    expect(detectActivePhotoDetailPresetId(edited)).toBeNull();
    copyPhotoDetailParamsToClipboard(edited);
    const pasted = readPhotoDetailParamsFromClipboard();
    expect(pasted).toEqual(edited);
    if (!pasted) return;
    expect(countPhotoDetailParamsDiff(core, pasted)).toBe(2);
  });

  it("シナリオ 3: JSON共有パックは0件ガード・内部ID非露出・重複3方針・8項目範囲/精度補正・破損防御を満たす", () => {
    const empty = exportPhotoDetailPackJson({ recipes: [], favoriteIds: [] });
    expect(empty.json).toBeNull();
    expect(empty.error).toBeTruthy();

    const core = extractPhotoDetailParams(createPhotoDetailSpecFromPreset("product_crisp_sharp"));
    let store = savePhotoDetailRecipe(loadPhotoDetailRecipes(), {
      name: "EC商品クリア",
      note: "旧メモ",
      params: core,
    }).nextState;
    const origId = store.recipes[0].id;
    store = togglePhotoDetailFavorite(store, origId);

    const exported = exportPhotoDetailPackJson(store);
    expect(exported.json).toBeTruthy();
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain('"presetId"');
    expect(exported.json).not.toContain("pdd_");

    expect(importPhotoDetailPackJson(store, "{bad", "skip").error).toBeTruthy();
    expect(
      importPhotoDetailPackJson(store, JSON.stringify({ schema: "other", recipes: [] }), "skip")
        .error,
    ).toBeTruthy();

    const dirtyPack = JSON.stringify({
      schema: PHOTO_DETAIL_PACK_SCHEMA,
      exportedAt: "2026-12-23T00:00:00.000Z",
      recipes: [
        {
          name: "EC商品クリア\u0007",
          note: "上書きメモ\u0000",
          favorite: false,
          params: {
            dehaze: 999,
            clarity: -999,
            texture: 24.6,
            sharpenAmount: 350,
            sharpenRadius: 1.78,
            sharpenThreshold: -10,
            lumaNoiseReduction: null,
            chromaNoiseReduction: 150,
          },
        },
        {
          name: PHOTO_DETAIL_PRESETS[0].label,
          note: "予約名",
          favorite: true,
          params: core,
        },
      ],
    });

    const skipped = importPhotoDetailPackJson(store, dirtyPack, "skip");
    expect(skipped.skippedCount).toBe(2);

    const overwritten = importPhotoDetailPackJson(store, dirtyPack, "overwrite");
    expect(overwritten.overwrittenCount).toBe(1);
    expect(overwritten.skippedCount).toBe(1);
    expect(overwritten.adjustedCount).toBeGreaterThanOrEqual(7);
    const updated = overwritten.nextState.recipes.find((r) => r.name === "EC商品クリア");
    expect(updated?.id).toBe(origId);
    expect(overwritten.nextState.favoriteIds).toContain(origId);
    expect(updated?.note).toBe("上書きメモ");
    expect(updated?.params).toEqual({
      dehaze: 100,
      clarity: -100,
      texture: 25,
      sharpenAmount: 200,
      sharpenRadius: 1.8,
      sharpenThreshold: 0,
      lumaNoiseReduction: 0,
      chromaNoiseReduction: 100,
    });

    const renamed = importPhotoDetailPackJson(store, dirtyPack, "rename");
    expect(renamed.renamedCount).toBe(2);
    expect(renamed.nextState.recipes).toHaveLength(3);
  });

  it("シナリオ 4: パネル描画で10px以上・透過無効ゼロ・操作バー＆自作欄・内部ID非露出を確認する", () => {
    const html = renderToStaticMarkup(
      createElement(PhotoDetailDehazePanel, {
        spec: createDefaultPhotoDetailDehazeSpec(),
        disabled: true,
        onUpdateParams: () => {},
        onApplyPreset: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onReset: () => {},
      }),
    );
    expect(html).not.toContain("text-[9px]");
    expect(html).not.toContain("text-[8px]");
    expect(html).not.toContain("disabled:opacity-40");
    expect(html).not.toContain("pdd_");
    expect(html).toContain('data-testid="photo-detail-ops-bar"');
    expect(html).toContain('data-testid="photo-detail-custom-recipes-section"');
    expect(html).toContain('data-testid="photo-detail-dehaze-compare-btn"');
  });
});
