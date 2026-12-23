import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { ChromaKeyPanel } from "../features/keying/ChromaKeyPanel";
import {
  CHROMA_KEY_PRESET_PACK_SCHEMA,
  CHROMA_KEY_PRESET_STORAGE_KEY,
  chromaKeyPresetActions,
  exportChromaKeyPresetsToJson,
  filterAndSortCustomPresets,
  getChromaKeyPresetStoreSnapshot,
  importChromaKeyPresetsFromJson,
} from "../features/keying/chromaKeyPresetStore";
import {
  applyKeyerParamsPreservingView,
  applyKeyerPreset,
  areKeyerConfigsEqual,
  createDefaultKeyerConfig,
  diffKeyerConfigFields,
  KEYER_PRESETS,
  type KeyerConfig,
} from "../features/keying/keyerMath";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe("Issue #715: 背景透過切り抜き 自作設定管理・コピー貼付・2案A/B比較・Undo/Redo・JSON共有 シナリオ", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    chromaKeyPresetActions.resetAllForTests();
  });

  it("シナリオ 1: 撮影環境別の自作キー設定の保存・お気に入り先頭固定・検索・適用（viewMode維持）・削除・永続化復旧", () => {
    const hairGreen: KeyerConfig = {
      ...createDefaultKeyerConfig(),
      mode: "chroma",
      keyColorHex: "#00a650",
      similarity: 0.34,
      smoothness: 0.12,
      spillSuppression: 0.8,
      matteChoke: 0.1,
      edgeFeather: 0.15,
      invertMatte: false,
      viewMode: "composite",
    };

    // 空名・既定名衝突は拒否される
    expect(chromaKeyPresetActions.savePreset({ name: "   ", config: hairGreen }).ok).toBe(false);
    expect(
      chromaKeyPresetActions.savePreset({ name: "グリーンバック", config: hairGreen }).ok,
    ).toBe(false);

    // 正常保存 2 件（クロマ & ルマ）
    const savedA = chromaKeyPresetActions.savePreset({
      name: "スタジオ緑・髪優先",
      note: "主照明 5600K・右リム光あり",
      config: hairGreen,
    });
    expect(savedA.ok).toBe(true);
    expect(savedA.preset).toBeDefined();

    // 重複名（前後空白・大小無視）は拒否される
    expect(
      chromaKeyPresetActions.savePreset({
        name: "  スタジオ緑・髪優先  ",
        config: hairGreen,
      }).ok,
    ).toBe(false);

    const lumaLogo: KeyerConfig = {
      ...applyKeyerPreset(createDefaultKeyerConfig(), "black_luma"),
      lumaLowThreshold: 0.22,
      lumaSoftness: 0.14,
      invertMatte: true,
      edgeFeather: 0.25,
      viewMode: "matte",
    };
    const savedB = chromaKeyPresetActions.savePreset({
      name: "ロゴ黒抜き・強め",
      note: "タイトル合成用",
      config: lumaLogo,
      favorite: true,
    });
    expect(savedB.ok).toBe(true);

    // 再読込（永続化復元）後も維持され、お気に入り先頭固定＆検索が効く
    chromaKeyPresetActions.reloadFromStorage();
    const snap = getChromaKeyPresetStoreSnapshot();
    expect(snap.presets).toHaveLength(2);
    expect(snap.favoriteIds).toEqual([savedB.preset?.id]);

    const sortedAll = filterAndSortCustomPresets(snap.presets, snap.favoriteIds, "", false);
    expect(sortedAll[0].name).toBe("ロゴ黒抜き・強め");
    expect(sortedAll[1].name).toBe("スタジオ緑・髪優先");

    const hitByNote = filterAndSortCustomPresets(snap.presets, snap.favoriteIds, "5600K", false);
    expect(hitByNote.map((p) => p.name)).toEqual(["スタジオ緑・髪優先"]);

    const hitFavOnly = filterAndSortCustomPresets(snap.presets, snap.favoriteIds, "", true);
    expect(hitFavOnly.map((p) => p.name)).toEqual(["ロゴ黒抜き・強め"]);

    // 適用時は現在の viewMode ("status") を壊さずキー設定のみ復元する
    const currentInStatus: KeyerConfig = {
      ...applyKeyerPreset(createDefaultKeyerConfig(), "blue_screen"),
      viewMode: "status",
    };
    const applied = applyKeyerParamsPreservingView(currentInStatus, savedA.preset?.params ?? {});
    expect(applied.viewMode).toBe("status");
    expect(applied.keyColorHex).toBe("#00a650");
    expect(applied.similarity).toBeCloseTo(0.34, 4);
    expect(applied.spillSuppression).toBeCloseTo(0.8, 4);
    expect(applied.matteChoke).toBeCloseTo(0.1, 4);
    expect(applied.edgeFeather).toBeCloseTo(0.15, 4);

    // 既定プリセット ID は削除できない
    expect(chromaKeyPresetActions.deletePreset("green_screen")).toBe(false);
    expect(chromaKeyPresetActions.deletePreset(savedB.preset?.id ?? "")).toBe(true);
    expect(getChromaKeyPresetStoreSnapshot().favoriteIds).toHaveLength(0);

    // 破損 JSON・孤立お気に入り ID からの安全復旧
    globalThis.localStorage.setItem(CHROMA_KEY_PRESET_STORAGE_KEY, "{broken-json");
    chromaKeyPresetActions.reloadFromStorage();
    expect(getChromaKeyPresetStoreSnapshot().presets).toHaveLength(0);
    expect(getChromaKeyPresetStoreSnapshot().favoriteIds).toHaveLength(0);

    globalThis.localStorage.setItem(
      CHROMA_KEY_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        presets: [
          {
            id: "ok-1",
            name: "復旧サンプル",
            note: "",
            params: { mode: "chroma", keyColorHex: "#00ff00", similarity: 5 },
          },
        ],
        favoriteIds: ["ok-1", "orphan-999"],
      }),
    );
    chromaKeyPresetActions.reloadFromStorage();
    const recovered = getChromaKeyPresetStoreSnapshot();
    expect(recovered.presets).toHaveLength(1);
    expect(recovered.presets[0].params.similarity).toBe(1);
    expect(recovered.favoriteIds).toEqual(["ok-1"]);
  });

  it("シナリオ 2: クリップ横断の共有クリップボード一括コピー＆貼付（未コピー無効・viewMode非干渉）", () => {
    const clipB: KeyerConfig = {
      ...applyKeyerPreset(createDefaultKeyerConfig(), "blue_screen"),
      viewMode: "matte",
    };

    // 未コピー時は貼付不可（null）
    expect(chromaKeyPresetActions.pasteOntoConfig(clipB)).toBeNull();

    const clipA: KeyerConfig = {
      ...createDefaultKeyerConfig(),
      mode: "chroma",
      keyColorHex: "#00b5d8",
      similarity: 0.41,
      smoothness: 0.09,
      spillSuppression: 0.72,
      matteChoke: -0.2,
      edgeFeather: 0.1,
      invertMatte: true,
      viewMode: "composite",
    };
    chromaKeyPresetActions.copyConfig(clipA);

    const pasted = chromaKeyPresetActions.pasteOntoConfig(clipB);
    expect(pasted).not.toBeNull();
    expect(pasted?.viewMode).toBe("matte");
    expect(pasted?.keyColorHex).toBe("#00b5d8");
    expect(pasted?.similarity).toBeCloseTo(0.41, 4);
    expect(pasted?.matteChoke).toBeCloseTo(-0.2, 4);
    expect(pasted?.invertMatte).toBe(true);
    expect(areKeyerConfigsEqual(clipA, pasted as KeyerConfig, { includeViewMode: false })).toBe(
      true,
    );
  });

  it("シナリオ 3: A/B 比較の差異項目数計算は viewMode 差および非稼働モードの項目差を混ぜない", () => {
    const base: KeyerConfig = {
      ...createDefaultKeyerConfig(),
      mode: "chroma",
      keyColorHex: "#00b140",
      similarity: 0.28,
      spillSuppression: 0.65,
      lumaLowThreshold: 0.1,
      viewMode: "composite",
    };
    const viewAndInactiveOnlyDiff: KeyerConfig = {
      ...base,
      lumaLowThreshold: 0.9,
      viewMode: "status",
    };
    expect(diffKeyerConfigFields(base, viewAndInactiveOnlyDiff)).toHaveLength(0);

    const tuned: KeyerConfig = {
      ...base,
      similarity: 0.42,
      spillSuppression: 0.9,
      viewMode: "matte",
    };
    const diffs = diffKeyerConfigFields(base, tuned);
    expect(diffs.map((d) => d.key)).toEqual(["similarity", "spillSuppression"]);

    const switchedToLuma: KeyerConfig = {
      ...base,
      mode: "luma",
      lumaMode: "white",
    };
    expect(diffKeyerConfigFields(base, switchedToLuma).map((d) => d.key)).toEqual(["mode"]);
  });

  it("シナリオ 4: JSON パック書き出し（0件ガード・内部ID非露出）と重複解決3方針・既定名保護・破損/範囲外防御", () => {
    // 0 件書き出しガード
    const emptyExp = exportChromaKeyPresetsToJson([], []);
    expect(emptyExp.ok).toBe(false);
    expect(emptyExp.error).toBeTruthy();

    // 2 件保存して書き出し
    const first = chromaKeyPresetActions.savePreset({
      name: "暗所青バック",
      note: "夜収録",
      config: {
        ...applyKeyerPreset(createDefaultKeyerConfig(), "blue_screen"),
        spillSuppression: 0.85,
      },
      favorite: true,
    });
    chromaKeyPresetActions.savePreset({
      name: "商品白抜き",
      note: "物撮りスタジオ",
      config: applyKeyerPreset(createDefaultKeyerConfig(), "white_luma"),
    });

    const exported = chromaKeyPresetActions.exportToJson();
    expect(exported.ok).toBe(true);
    expect(exported.count).toBe(2);
    expect(exported.json).toContain(CHROMA_KEY_PRESET_PACK_SCHEMA);
    // 内部 ID が書き出し JSON に含まれない
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("custom-");
    expect(exported.json).not.toContain(CHROMA_KEY_PRESET_STORAGE_KEY);

    // 破損 JSON / 空配列防御
    expect(importChromaKeyPresetsFromJson("{bad", [], [], "skip").ok).toBe(false);
    expect(importChromaKeyPresetsFromJson(JSON.stringify({ presets: [] }), [], [], "skip").ok).toBe(
      false,
    );

    // 空環境へ復元
    const emptyEnv = importChromaKeyPresetsFromJson(exported.json, [], [], "skip");
    expect(emptyEnv.ok).toBe(true);
    expect(emptyEnv.addedCount).toBe(2);
    expect(emptyEnv.favoriteIds).toHaveLength(1);

    // 既存あり＋重複解決 3 方針 + 既定名衝突保護 + 不正 HEX / 範囲外数値サニタイズ + 不正項目除外
    const mixedPack = JSON.stringify({
      schema: CHROMA_KEY_PRESET_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          name: "暗所青バック",
          note: "上書きメモ",
          favorite: false,
          params: { mode: "chroma", keyColorHex: "not-a-color", similarity: 99, matteChoke: -9 },
        },
        {
          name: KEYER_PRESETS[0].label, // 既定名「グリーンバック」
          note: "既定名テスト",
          params: { mode: "chroma", keyColorHex: "#00b140" },
        },
        {
          name: "不正方式項目",
          params: { mode: "unknown_mode" },
        },
        "not-an-object",
      ],
    });

    const snap = getChromaKeyPresetStoreSnapshot();
    const skipRes = importChromaKeyPresetsFromJson(
      mixedPack,
      snap.presets,
      snap.favoriteIds,
      "skip",
    );
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.defaultConflictCount).toBe(1);
    expect(skipRes.invalidCount).toBe(2);
    expect(skipRes.sanitizedCount).toBe(1);

    const overwriteRes = importChromaKeyPresetsFromJson(
      mixedPack,
      snap.presets,
      snap.favoriteIds,
      "overwrite",
    );
    expect(overwriteRes.overwrittenCount).toBe(1);
    // 既定名は overwrite でも既定を上書きせず別名追加される
    expect(overwriteRes.defaultConflictCount).toBe(1);
    expect(overwriteRes.renamedCount).toBe(1);
    expect(overwriteRes.addedCount).toBe(1);
    const updatedBlue = overwriteRes.presets.find((p) => p.name === "暗所青バック");
    expect(updatedBlue?.id).toBe(first.preset?.id);
    expect(updatedBlue?.note).toBe("上書きメモ");
    expect(updatedBlue?.params.keyColorHex).toBe("#00b140");
    expect(updatedBlue?.params.similarity).toBe(1);
    expect(updatedBlue?.params.matteChoke).toBe(-1);
    // 上書き時に既存お気に入り状態が維持される
    expect(overwriteRes.favoriteIds).toContain(first.preset?.id);

    const renameRes = importChromaKeyPresetsFromJson(
      mixedPack,
      snap.presets,
      snap.favoriteIds,
      "rename",
    );
    expect(renameRes.renamedCount).toBe(2);
    expect(renameRes.presets.some((p) => p.name === "暗所青バック (2)")).toBe(true);
    expect(renameRes.presets.some((p) => p.name === "グリーンバック (2)")).toBe(true);
  });

  it("シナリオ 5: SSR 描画で英語禁止ラベル・内部ID・固定UI色・極小文字・未定義disabledトークンが 0 件", () => {
    const saved = chromaKeyPresetActions.savePreset({
      name: "配信グリーン",
      note: "デスク照明",
      config: createDefaultKeyerConfig(),
      favorite: true,
    });

    const html = renderToStaticMarkup(
      createElement(ChromaKeyPanel, {
        value: createDefaultKeyerConfig(),
        defaultExchangeOpen: true,
      }),
    );

    expect(html).toContain('data-testid="keyer-quick-actions"');
    expect(html).toContain('data-testid="keyer-custom-presets-section"');
    expect(html).toContain('data-testid="keyer-exchange-drawer"');
    expect(html).toContain("配信グリーン");
    expect(html).toContain("デスク照明");
    expect(saved.preset?.id).toBeTruthy();
    expect(html).not.toContain(saved.preset?.id ?? "__never__");
    expect(html).not.toContain("Chroma Key");
    expect(html).not.toContain("Luma Key");
    expect(html).not.toContain("Green Screen");
    expect(html).not.toContain("Blue Screen");
    expect(html).not.toContain("chromakey=color=");
    expect(html).not.toContain("text-white");
    expect(html).not.toContain("opacity-60");
    expect(html).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
  });
});
