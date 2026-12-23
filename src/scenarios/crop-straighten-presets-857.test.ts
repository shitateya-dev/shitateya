import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CropStraightenPanel } from "../features/photo/CropStraightenPanel";
import {
  CROP_ASPECT_PRESETS,
  createDefaultCropStraightenConfig,
  rotateCrop90,
  selectCropAspectPreset,
  setCropGuideOverlay,
  setStraightenAngle,
  toggleCropFlip,
  toggleCropStraightenEnabled,
} from "../features/photo/cropStraightenEngine";
import {
  applyCropStraightenCoreParams,
  areCropStraightenParamsEqual,
  CROP_STRAIGHTEN_PACK_SCHEMA,
  CROP_STRAIGHTEN_PRESET_STORAGE_KEY,
  clearCropStraightenParamsClipboard,
  copyCropStraightenParamsToClipboard,
  countCropStraightenParamsDiff,
  deleteCropStraightenRecipe,
  exportCropStraightenPackJson,
  extractCropStraightenParams,
  filterCropStraightenRecipes,
  importCropStraightenPackJson,
  loadCropStraightenRecipes,
  readCropStraightenParamsFromClipboard,
  saveCropStraightenRecipe,
  toggleCropStraightenFavorite,
} from "../features/photo/cropStraightenPresetStore";

const ROOT = path.resolve(__dirname, "../..");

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

describe("Issue #857: 切り抜き・傾き補正の自作構図レシピ・コピー貼付・2案比較・専用履歴・共有シナリオ", () => {
  let mem: ReturnType<typeof installMemoryStorage>;

  beforeEach(() => {
    mem = installMemoryStorage();
    clearCropStraightenParamsClipboard();
  });

  afterEach(() => {
    clearCropStraightenParamsClipboard();
    mem.restore();
  });

  it("シナリオ 1: 自作構図レシピ保存・メモ・既定縦横比予約保護・★先頭固定・検索・削除・永続化・破損復旧と孤立ID除去が動作する", () => {
    const baseCfg = setCropGuideOverlay(
      toggleCropFlip(
        rotateCrop90(
          setStraightenAngle(
            selectCropAspectPreset(createDefaultCropStraightenConfig(), "1:1", 1920, 1080),
            3.5,
            1920,
            1080,
          ),
          "cw",
          1920,
          1080,
        ),
        "horizontal",
      ),
      "golden",
    );
    const paramsA = extractCropStraightenParams(baseCfg);
    let store = loadCropStraightenRecipes();

    // 標準の縦横比ラベル（全9種）は予約保護される
    for (const preset of CROP_ASPECT_PRESETS) {
      const reserved = saveCropStraightenRecipe(store, {
        name: preset.label,
        note: "上書き試行",
        params: paramsA,
      });
      expect(reserved.error).toContain("予約");
      expect(reserved.savedRecipe).toBeNull();
    }

    // 空名は拒否される
    expect(saveCropStraightenRecipe(store, { name: "   ", params: paramsA }).error).not.toBeNull();

    const first = saveCropStraightenRecipe(store, {
      name: "SNS正方形サムネ",
      note: "水平補正と黄金比ガイド",
      params: paramsA,
    });
    expect(first.error).toBeNull();
    expect(first.savedRecipe).not.toBeNull();
    store = first.nextState;

    const secondParams = extractCropStraightenParams(
      selectCropAspectPreset(createDefaultCropStraightenConfig(), "4:5", 1920, 1080),
    );
    const second = saveCropStraightenRecipe(store, {
      name: "縦長EC商品カット",
      note: "白背景の定番構図",
      params: secondParams,
    });
    expect(second.error).toBeNull();
    store = second.nextState;

    // お気に入り設定で先頭固定＆★のみ絞り込み
    if (!first.savedRecipe || !second.savedRecipe) throw new Error("missing recipes");
    store = toggleCropStraightenFavorite(store, first.savedRecipe.id);
    expect(filterCropStraightenRecipes(store, "", false).map((r) => r.name)).toEqual([
      "SNS正方形サムネ",
      "縦長EC商品カット",
    ]);
    expect(filterCropStraightenRecipes(store, "", true).map((r) => r.name)).toEqual([
      "SNS正方形サムネ",
    ]);
    expect(filterCropStraightenRecipes(store, "白背景", false).map((r) => r.name)).toEqual([
      "縦長EC商品カット",
    ]);
    expect(filterCropStraightenRecipes(store, "sns", false).map((r) => r.name)).toEqual([
      "SNS正方形サムネ",
    ]);

    // 同名保存は既存 ID・お気に入りを保持して更新
    const updated = saveCropStraightenRecipe(store, {
      name: "SNS正方形サムネ",
      note: "更新メモ",
      params: { ...paramsA, straightenDeg: -2.0 },
    });
    expect(updated.updatedExisting).toBe(true);
    expect(updated.savedRecipe?.id).toBe(first.savedRecipe.id);
    expect(updated.nextState.favoriteIds).toContain(first.savedRecipe.id);
    store = updated.nextState;

    // 永続化・再読み込み復元
    const reloaded = loadCropStraightenRecipes();
    expect(reloaded.recipes).toHaveLength(2);
    expect(reloaded.favoriteIds).toEqual([first.savedRecipe.id]);

    // 孤立お気に入り ID の除去と予約名混入の除外
    mem.data.set(
      CROP_STRAIGHTEN_PRESET_STORAGE_KEY,
      JSON.stringify({
        recipes: [
          { id: "csp_ok", name: "通常構図", note: "ok", params: paramsA },
          { id: "csp_bad", name: "16:9", note: "予約名", params: paramsA },
        ],
        favoriteIds: ["csp_ok", "csp_orphan_missing"],
      }),
    );
    const sanitizedLoad = loadCropStraightenRecipes();
    expect(sanitizedLoad.recipes.map((r) => r.name)).toEqual(["通常構図"]);
    expect(sanitizedLoad.favoriteIds).toEqual(["csp_ok"]);

    // 削除でお気に入りからも除去
    const afterDelete = deleteCropStraightenRecipe(sanitizedLoad, "csp_ok");
    expect(afterDelete.recipes).toHaveLength(0);
    expect(afterDelete.favoriteIds).toHaveLength(0);

    // 破損 JSON からの安全初期復旧
    mem.data.set(CROP_STRAIGHTEN_PRESET_STORAGE_KEY, "{broken-json");
    const recovered = loadCropStraightenRecipes();
    expect(recovered.recipes).toEqual([]);
    expect(recovered.favoriteIds).toEqual([]);
  });

  it("シナリオ 2: ディープコピー貼付・バイパス独立の差分件数計算・コア適用が正確に動作する", () => {
    const cfgA = setCropGuideOverlay(
      toggleCropFlip(
        rotateCrop90(
          setStraightenAngle(
            selectCropAspectPreset(createDefaultCropStraightenConfig(), "16:9", 1920, 1080),
            6.5,
            1920,
            1080,
          ),
          "cw",
          1920,
          1080,
        ),
        "horizontal",
      ),
      "diagonal",
    );
    const paramsA = extractCropStraightenParams(cfgA);

    // コピー後に元オブジェクトを書き換えてもクリップボードは独立
    const mutableCopy = { ...paramsA, rect: { ...paramsA.rect } };
    copyCropStraightenParamsToClipboard(mutableCopy);
    mutableCopy.rect.x = 0.99;
    const pasted = readCropStraightenParamsFromClipboard();
    expect(pasted).not.toBeNull();
    if (!pasted) throw new Error("missing clipboard");
    expect(areCropStraightenParamsEqual(pasted, paramsA)).toBe(true);

    // 読み出した値の変更もクリップボードに影響しない
    const pastedMut = { ...pasted, rect: { ...pasted.rect } };
    pastedMut.rect.y = 0.88;
    expect(readCropStraightenParamsFromClipboard()?.rect.y).toBe(paramsA.rect.y);

    // 差分項目数計算（aspectPreset / rect / straightenDeg / rotate90Steps / flipHorizontal / guideOverlay = 6項目）
    const defaultParams = extractCropStraightenParams(createDefaultCropStraightenConfig());
    const diff = countCropStraightenParamsDiff(defaultParams, paramsA);
    expect(diff).toBe(6);

    // enabled バイパス切替はコア適用時も既存バイパス状態を保持する
    const bypassedTarget = toggleCropStraightenEnabled(createDefaultCropStraightenConfig());
    const appliedToBypassed = applyCropStraightenCoreParams(bypassedTarget, pasted);
    expect(appliedToBypassed.enabled).toBe(false);
    expect(appliedToBypassed.aspectPreset).toBe("16:9");
    expect(appliedToBypassed.straightenDeg).toBe(6.5);
    expect(appliedToBypassed.guideOverlay).toBe("diagonal");
    expect(appliedToBypassed.flipHorizontal).toBe(true);
    expect(appliedToBypassed.rotate90Steps).toBe(1);
  });

  it("シナリオ 3: JSON パック書き出しの内部 ID 非露出・0件ガード・重複3方針・範囲/列挙サニタイズ・破損防御が動作する", () => {
    let store = loadCropStraightenRecipes();

    // 0件書き出しは安全にガードされる
    const emptyExport = exportCropStraightenPackJson(store);
    expect(emptyExport.json).toBeNull();
    expect(emptyExport.count).toBe(0);
    expect(emptyExport.error).not.toBeNull();

    const baseParams = extractCropStraightenParams(
      setCropGuideOverlay(
        setStraightenAngle(
          selectCropAspectPreset(createDefaultCropStraightenConfig(), "4:5", 1920, 1080),
          4.2,
          1920,
          1080,
        ),
        "golden",
      ),
    );
    const saved = saveCropStraightenRecipe(store, {
      name: "看板カット",
      note: "水平基準",
      params: baseParams,
    });
    if (!saved.savedRecipe) throw new Error("missing saved");
    store = toggleCropStraightenFavorite(saved.nextState, saved.savedRecipe.id);

    // 書き出し JSON に内部識別子（"id" / "presetId" / "csp_"）を一切含まない
    const exported = exportCropStraightenPackJson(store);
    expect(exported.error).toBeNull();
    expect(exported.count).toBe(1);
    expect(exported.json).not.toBeNull();
    const jsonText = exported.json ?? "";
    expect(jsonText).not.toContain('"id"');
    expect(jsonText).not.toContain('"presetId"');
    expect(jsonText).not.toContain("csp_");

    // 異常値・未知列挙・制御文字を含むパックを skip / overwrite / rename で検証
    const dirtyPack = JSON.stringify({
      schema: CROP_STRAIGHTEN_PACK_SCHEMA,
      exportedAt: "2026-12-23T00:00:00.000Z",
      recipes: [
        {
          name: "看板カット",
          note: "上書き後のメモ\u0007\u001b",
          favorite: false,
          params: {
            aspectPreset: "unknown_aspect",
            customRatio: 99,
            rect: { x: 0.9, y: 0.9, width: 0.001, height: 0.5 },
            straightenDeg: 80,
            rotate90Steps: -1,
            flipHorizontal: "bad",
            flipVertical: true,
            autoConstrainedInscribed: "yes",
            guideOverlay: "invalid_guide",
          },
        },
        {
          name: "1:1",
          note: "予約名はスキップ",
          favorite: false,
          params: baseParams,
        },
        {
          name: "新規横バナー\u0000",
          note: "SNS向け",
          favorite: true,
          params: {
            aspectPreset: "16:9",
            rect: { x: 0.8, y: 0.8, width: 0.6, height: 0.6 },
            straightenDeg: -60,
            rotate90Steps: 5,
            flipHorizontal: false,
            flipVertical: false,
            autoConstrainedInscribed: true,
            guideOverlay: "thirds",
          },
        },
      ],
    });

    // 1) skip 方針: 既存を壊さず新規のみ追加＆予約名スキップ
    const skipRes = importCropStraightenPackJson(store, dirtyPack, "skip");
    expect(skipRes.error).toBeNull();
    expect(skipRes.addedCount).toBe(1);
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.adjustedCount).toBeGreaterThan(0);
    const addedBanner = skipRes.nextState.recipes.find((r) => r.name === "新規横バナー");
    expect(addedBanner).toBeDefined();
    expect(addedBanner?.params.rect.x).toBeCloseTo(0.4, 4);
    expect(addedBanner?.params.rect.y).toBeCloseTo(0.4, 4);
    expect(addedBanner?.params.straightenDeg).toBe(-45);
    expect(addedBanner?.params.rotate90Steps).toBe(1);
    expect(skipRes.nextState.favoriteIds).toContain(addedBanner?.id);

    // 2) overwrite 方針: 既存 ID と既存 ★ お気に入り状態を保持し範囲・列挙・制御文字を補正
    const overwriteRes = importCropStraightenPackJson(store, dirtyPack, "overwrite");
    expect(overwriteRes.error).toBeNull();
    expect(overwriteRes.overwrittenCount).toBe(1);
    const overwritten = overwriteRes.nextState.recipes.find((r) => r.name === "看板カット");
    expect(overwritten?.id).toBe(saved.savedRecipe.id);
    expect(overwriteRes.nextState.favoriteIds).toContain(saved.savedRecipe.id);
    expect(overwritten?.note).toBe("上書き後のメモ");
    expect(overwritten?.params.aspectPreset).toBe("free");
    expect(overwritten?.params.customRatio).toBe(20);
    expect(overwritten?.params.rect.width).toBe(0.02);
    expect(overwritten?.params.rect.x).toBe(0.9);
    expect(overwritten?.params.rect.y).toBe(0.5);
    expect(overwritten?.params.straightenDeg).toBe(45);
    expect(overwritten?.params.rotate90Steps).toBe(3);
    expect(overwritten?.params.flipHorizontal).toBe(false);
    expect(overwritten?.params.flipVertical).toBe(true);
    expect(overwritten?.params.autoConstrainedInscribed).toBe(true);
    expect(overwritten?.params.guideOverlay).toBe("thirds");

    // 3) rename 方針: 同名を別名追加
    const renameRes = importCropStraightenPackJson(store, dirtyPack, "rename");
    expect(renameRes.error).toBeNull();
    expect(renameRes.renamedCount).toBe(1);
    expect(renameRes.nextState.recipes.some((r) => r.name === "看板カット (2)")).toBe(true);

    // 4) 破損 JSON と非対応スキーマを安全に拒否し既存データを壊さない
    const badJson = importCropStraightenPackJson(store, "{oops", "skip");
    expect(badJson.error).not.toBeNull();
    expect(badJson.nextState).toBe(store);

    const badSchema = importCropStraightenPackJson(
      store,
      JSON.stringify({ schema: "unknown.v99", recipes: [] }),
      "skip",
    );
    expect(badSchema.error).not.toBeNull();
    expect(badSchema.nextState).toBe(store);
  });

  it("シナリオ 4: パネル描画・裸 hover:brightness-110 解消・重複時単一ラベル・内部ID非露出・CSS衛生を確認する", () => {
    const store = saveCropStraightenRecipe(loadCropStraightenRecipes(), {
      name: "確認用レシピ",
      note: "テストメモ",
      params: extractCropStraightenParams(
        selectCropAspectPreset(createDefaultCropStraightenConfig(), "16:9", 1920, 1080),
      ),
    }).nextState;
    const savedId = store.recipes[0]?.id ?? "";

    const html = renderToStaticMarkup(
      createElement(CropStraightenPanel, {
        canvasWidth: 1920,
        canvasHeight: 1080,
        config: createDefaultCropStraightenConfig(),
        onChange: () => {},
        scopeKey: "photo-1",
      }),
    );

    expect(html).toContain('data-testid="crop-ops-bar"');
    expect(html).toContain('data-testid="crop-undo-btn"');
    expect(html).toContain('data-testid="crop-redo-btn"');
    expect(html).toContain('data-testid="crop-copy-btn"');
    expect(html).toContain('data-testid="crop-paste-btn"');
    expect(html).toContain('data-testid="crop-ab-capture-a-btn"');
    expect(html).toContain('data-testid="crop-ab-toggle-btn"');
    expect(html).toContain('data-testid="crop-share-toggle-btn"');
    expect(html).toContain('data-testid="crop-custom-recipes-section"');
    expect(html).toContain("確認用レシピ");
    expect(html).not.toContain("csp_");
    if (savedId) expect(html).not.toContain(savedId);

    const src = fs.readFileSync(
      path.join(ROOT, "src/features/photo/CropStraightenPanel.tsx"),
      "utf8",
    );
    // 裸の hover:brightness-* が残っていないこと
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).toContain("enabled:hover:brightness-110");
    // text-[<10px] および disabled:opacity-<100 がゼロであること
    expect(src).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?px)\]/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    // 重複時ラベルは 1 箇所のみ
    expect((src.match(/重複時:/g) ?? []).length).toBe(1);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(0);
  });
});
