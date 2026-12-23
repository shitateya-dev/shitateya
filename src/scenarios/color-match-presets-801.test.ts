import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ColorMatchWipePanel,
  createDefaultColorMatchWipeConfig,
  getBuiltinReferenceShots,
  registerReferenceShotInConfig,
  updateWipeSettingsInConfig,
} from "../features/color/ColorMatchWipePanel";
import {
  areCoreSettingsEqual,
  COLOR_MATCH_PACK_SCHEMA,
  COLOR_MATCH_PRESET_STORAGE_KEY,
  clearColorMatchClipboard,
  copyColorMatchSettingsToClipboard,
  countCoreSettingsDiff,
  deleteColorMatchPreset,
  exportColorMatchPackJson,
  extractCoreSettings,
  filterColorMatchPresets,
  importColorMatchPackJson,
  loadColorMatchPresets,
  mergeCoreSettingsWithWipe,
  readColorMatchSettingsFromClipboard,
  saveColorMatchPreset,
  toggleColorMatchFavorite,
} from "../features/color/colorMatchPresetStore";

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

describe("Issue #801: 色合わせ・比較パネルの視認性修正・自作設定・比較・共有シナリオ", () => {
  let mem: ReturnType<typeof installMemoryStorage>;

  beforeEach(() => {
    mem = installMemoryStorage();
    clearColorMatchClipboard();
  });

  afterEach(() => {
    clearColorMatchClipboard();
    mem.restore();
  });

  it("シナリオ 1: 白点3桁入力欄のスピナー排除・全文字10px以上・透過低下/直書きエラー背景ゼロ・既存HUD互換を満たす", () => {
    const builtins = getBuiltinReferenceShots();
    const config = registerReferenceShotInConfig(createDefaultColorMatchWipeConfig(), builtins[0]);
    const html = renderToStaticMarkup(
      createElement(ColorMatchWipePanel, {
        config,
        onChange: () => {},
        disabled: true,
      }),
    );

    expect(html).toContain('data-testid="wb-white-point-r"');
    expect(html).toContain('data-testid="wb-white-point-g"');
    expect(html).toContain('data-testid="wb-white-point-b"');
    expect(html).toContain('value="255"');
    expect(html).toContain("[appearance:textfield]");
    expect(html).not.toContain("text-[9px]");
    expect(html).not.toContain("text-[8px]");
    expect(html).not.toContain("disabled:opacity-");
    expect(html).not.toContain("opacity-60");
    expect(html).not.toContain("bg-[rgba(224,90,90,0.12)]");
    expect(html).toContain("bg-[var(--canvas-hud-bg)]");
    expect(html).toContain("bg-[var(--select-bg-disabled)]");
    expect(html).toContain('data-testid="color-match-ops-bar"');
    expect(html).toContain('data-testid="color-match-custom-presets-section"');
  });

  it("シナリオ 2: 自作設定の永続保存・お気に入り先頭固定・検索・既定4種保護・生画素除外・破損復旧が動作する", () => {
    const builtins = getBuiltinReferenceShots();
    const base = registerReferenceShotInConfig(
      {
        ...createDefaultColorMatchWipeConfig(),
        whiteBalanceMode: "white-point",
        whitePointRgb: [240, 232, 210],
        whiteBalanceStrength: 0.75,
        matchStrength: 0.65,
      },
      builtins[1],
    );
    const core = extractCoreSettings(base);

    let store = loadColorMatchPresets();
    const reserved = saveColorMatchPreset(store, {
      name: "昼光ニュートラル",
      note: "上書き試行",
      settings: core,
    });
    expect(reserved.error).toContain("予約");
    expect(reserved.savedPreset).toBeNull();

    const first = saveColorMatchPreset(store, {
      name: "夕方キッチン",
      note: "暖色寄り基準",
      settings: core,
    });
    expect(first.error).toBeNull();
    store = first.nextState;

    const second = saveColorMatchPreset(store, {
      name: "朝の窓辺",
      note: "クール控えめ",
      settings: {
        ...core,
        whitePointRgb: [220, 235, 255],
      },
    });
    store = second.nextState;

    // 永続領域に生画素バッファ previewRgba を保存していないことを確認
    const rawSaved = mem.data.get(COLOR_MATCH_PRESET_STORAGE_KEY) ?? "";
    expect(rawSaved).not.toContain("previewRgba");

    // お気に入りを付けた「夕方キッチン」が常に先頭へ来る
    if (!first.savedPreset) throw new Error("savedPreset missing");
    store = toggleColorMatchFavorite(store, first.savedPreset.id);
    const listed = filterColorMatchPresets(store, "", false);
    expect(listed[0]?.name).toBe("夕方キッチン");

    // メモ検索・お気に入り絞り込み
    expect(filterColorMatchPresets(store, "クール", false).map((p) => p.name)).toEqual([
      "朝の窓辺",
    ]);
    expect(filterColorMatchPresets(store, "", true).map((p) => p.name)).toEqual(["夕方キッチン"]);

    // 再読み込み＆孤立ID除外・破損 JSON 復旧
    const reloaded = loadColorMatchPresets();
    expect(reloaded.presets.length).toBe(2);
    expect(reloaded.favoriteIds.length).toBe(1);

    mem.data.set(COLOR_MATCH_PRESET_STORAGE_KEY, "{broken-json");
    expect(loadColorMatchPresets().presets).toEqual([]);

    // 削除
    const afterDelete = deleteColorMatchPreset(reloaded, first.savedPreset.id);
    expect(afterDelete.presets.length).toBe(1);
    expect(afterDelete.favoriteIds.length).toBe(0);
  });

  it("シナリオ 3: コピー貼付とコア復元はワイプ表示設定を分離保持し、差分項目数を正確に算出する", () => {
    const builtins = getBuiltinReferenceShots();
    const cutA = registerReferenceShotInConfig(
      updateWipeSettingsInConfig(
        {
          ...createDefaultColorMatchWipeConfig(),
          whiteBalanceMode: "white-point",
          whitePointRgb: [230, 225, 210],
          whiteBalanceStrength: 0.8,
          matchStrength: 0.6,
        },
        { wipeEnabled: true, wipePositionPct: 35, wipeOrientation: "vertical" },
      ),
      builtins[2],
    );

    const cutB = updateWipeSettingsInConfig(createDefaultColorMatchWipeConfig(), {
      wipeEnabled: false,
      wipePositionPct: 72,
      wipeOrientation: "horizontal",
      wipeCompareMode: "before-after",
    });

    // ワイプ設定だけの変更はコア等値判定で差分 0
    const cutAWipeChanged = updateWipeSettingsInConfig(cutA, {
      wipeEnabled: false,
      wipePositionPct: 10,
      wipeOrientation: "horizontal",
    });
    expect(
      areCoreSettingsEqual(extractCoreSettings(cutA), extractCoreSettings(cutAWipeChanged)),
    ).toBe(true);

    // クリップボードへコピーし cutB へ貼付しても cutB のワイプ状態が維持される
    copyColorMatchSettingsToClipboard(extractCoreSettings(cutA));
    const copied = readColorMatchSettingsFromClipboard();
    expect(copied).not.toBeNull();
    if (!copied) return;

    const merged = mergeCoreSettingsWithWipe(copied, cutB, builtins);
    expect(merged.wipeEnabled).toBe(false);
    expect(merged.wipePositionPct).toBe(72);
    expect(merged.wipeOrientation).toBe("horizontal");
    expect(merged.whitePointRgb).toEqual([230, 225, 210]);
    expect(merged.referenceShot?.label).toBe(builtins[2].label);
    expect(merged.referenceShot?.previewRgba).toBeDefined();

    // 差分件数
    expect(
      countCoreSettingsDiff(extractCoreSettings(cutA), extractCoreSettings(cutB)),
    ).toBeGreaterThan(0);
  });

  it("シナリオ 4: JSON 共有パックは0件ガード・内部ID/生画素非露出・重複3方針・範囲補正・破損防御を満たす", () => {
    const emptyExport = exportColorMatchPackJson({ presets: [], favoriteIds: [] });
    expect(emptyExport.json).toBeNull();
    expect(emptyExport.error).toBeTruthy();

    const builtins = getBuiltinReferenceShots();
    const core = extractCoreSettings(
      registerReferenceShotInConfig(
        {
          ...createDefaultColorMatchWipeConfig(),
          whiteBalanceMode: "gray-world",
          whitePointRgb: [240, 242, 245],
          whiteBalanceStrength: 0.7,
        },
        builtins[0],
      ),
    );

    let store = saveColorMatchPreset(loadColorMatchPresets(), {
      name: "シネマ暖調",
      note: "旧メモ",
      settings: core,
    }).nextState;
    const origId = store.presets[0].id;
    store = toggleColorMatchFavorite(store, origId);

    const exported = exportColorMatchPackJson(store);
    expect(exported.json).toBeTruthy();
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("cmp_");
    expect(exported.json).not.toContain("previewRgba");

    // 破損 / 不正スキーマ防御
    expect(importColorMatchPackJson(store, "{bad", "skip").error).toBeTruthy();
    expect(
      importColorMatchPackJson(store, JSON.stringify({ schema: "other.v1", presets: [] }), "skip")
        .error,
    ).toBeTruthy();

    // 範囲外・非有限・制御文字混入パック
    const dirtyPack = JSON.stringify({
      schema: COLOR_MATCH_PACK_SCHEMA,
      exportedAt: "2026-12-23T00:00:00.000Z",
      presets: [
        {
          name: "シネマ暖調\u0007",
          note: "上書きメモ\u0000",
          favorite: false,
          settings: {
            whiteBalance: {
              rGain: 99,
              gGain: -5,
              bGain: null,
              temperatureDelta: 999,
              tintDelta: -999,
            },
            whiteBalanceStrength: 5,
            whitePointRgb: [300, -10, 128.4],
            whiteBalanceMode: "invalid-mode",
            matchStrength: -1,
            referenceShot: {
              label: "外部基準\u001b",
              source: "upload",
              stats: { meanL: 150, stdL: -4, meanA: 200, stdA: 200, meanB: -200, stdB: -1 },
            },
          },
        },
        {
          name: "昼光ニュートラル",
          note: "予約名回避",
          favorite: true,
          settings: core,
        },
      ],
    });

    // 1. skip
    const skipped = importColorMatchPackJson(store, dirtyPack, "skip");
    expect(skipped.skippedCount).toBe(2);
    expect(skipped.nextState.presets[0].note).toBe("旧メモ");

    // 2. overwrite（内部IDとお気に入りを保持しつつサニタイズ値で上書き）
    const overwritten = importColorMatchPackJson(store, dirtyPack, "overwrite");
    expect(overwritten.overwrittenCount).toBe(1);
    expect(overwritten.skippedCount).toBe(1);
    expect(overwritten.adjustedCount).toBeGreaterThan(5);
    const updated = overwritten.nextState.presets.find((p) => p.name === "シネマ暖調");
    expect(updated?.id).toBe(origId);
    expect(overwritten.nextState.favoriteIds).toContain(origId);
    expect(updated?.note).toBe("上書きメモ");
    expect(updated?.settings.whiteBalance.rGain).toBe(6);
    expect(updated?.settings.whiteBalance.gGain).toBe(0.2);
    expect(updated?.settings.whitePointRgb).toEqual([255, 0, 128]);
    expect(updated?.settings.whiteBalanceMode).toBe("none");
    expect(updated?.settings.referenceShot?.stats.meanL).toBe(100);
    expect(updated?.settings.referenceShot?.stats.stdL).toBe(0);

    // 3. rename（重複・予約名とも別名で安全追加）
    const renamed = importColorMatchPackJson(store, dirtyPack, "rename");
    expect(renamed.renamedCount).toBe(2);
    expect(renamed.nextState.presets.length).toBe(3);
  });
});
