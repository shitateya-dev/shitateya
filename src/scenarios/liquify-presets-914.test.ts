import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { LiquifyPanel } from "../features/photo/LiquifyPanel";
import {
  applySettingsPreservingEnabled,
  cloneLiquifySettings,
  countLiquifySettingsDiff,
  createLiquifyHistory,
  deleteLiquifyPreset,
  exportLiquifyPresetsJson,
  filterAndSortLiquifyPresets,
  importLiquifyPresetsJson,
  LIQUIFY_HISTORY_LIMIT,
  LIQUIFY_PRESET_PACK_SCHEMA,
  LIQUIFY_PRESETS_STORAGE_KEY,
  type LiquifyRecipeSettings,
  loadLiquifyPresetsFromStorage,
  pushLiquifyHistory,
  redoLiquifyHistory,
  saveCustomLiquifyPreset,
  saveLiquifyPresetsToStorage,
  toggleLiquifyPresetFavorite,
  undoLiquifyHistory,
} from "../features/photo/liquifyPresetStore";
import {
  appendLiquifyStroke,
  applyLiquifyPreset,
  createDefaultLiquifyConfig,
  LIQUIFY_PRESETS,
} from "../features/photo/liquifyWarpEngine";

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
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makeSampleSettings(overrides: Partial<LiquifyRecipeSettings> = {}): LiquifyRecipeSettings {
  const baseCfg = appendLiquifyStroke(createDefaultLiquifyConfig(), {
    mode: "push",
    x: 0.35,
    y: 0.5,
    dx: 0.08,
    dy: -0.02,
    radius: 0.24,
    strength: 72,
    pinEdges: true,
  });
  return {
    mode: "push",
    radius: 0.24,
    strength: 72,
    config: baseCfg,
    ...overrides,
  };
}

const originalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  if (originalStorageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", originalStorageDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

describe("Issue #914: ゆがみ補正 自作レシピ・比較・双方向履歴・チーム共有シナリオ", () => {
  it("シナリオ 1: 自作レシピの名前・メモ保存、永続化・破損復旧、★先頭固定・検索、削除および既定プリセット保護が機能する", () => {
    const storage = createMemoryStorage();
    const s1 = makeSampleSettings({ mode: "bloat", radius: 0.28, strength: 68 });
    const s2 = makeSampleSettings({
      mode: "pucker",
      radius: 0.16,
      strength: 54,
      config: applyLiquifyPreset("portrait_slim"),
    });

    // 既定プリセットと同名は保存不可で保護される
    const blocked = saveCustomLiquifyPreset([], {
      name: LIQUIFY_PRESETS[0].label,
      memo: "上書きテスト",
      settings: s1,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.nextPresets).toHaveLength(0);

    // 2件保存して永続化
    const r1 = saveCustomLiquifyPreset([], {
      name: "輪郭やわらか補正",
      memo: "人物バストアップ向け",
      settings: s1,
    });
    expect(r1.ok).toBe(true);
    const r2 = saveCustomLiquifyPreset(r1.nextPresets, {
      name: "商品エッジ引き締め",
      memo: "ボトル撮影用",
      settings: s2,
    });
    expect(r2.ok).toBe(true);
    expect(saveLiquifyPresetsToStorage(r2.nextPresets, storage)).toBe(true);

    // ストレージから復元し、★登録したレシピが先頭固定される
    const loaded = loadLiquifyPresetsFromStorage(storage);
    expect(loaded.recovered).toBe(false);
    expect(loaded.presets).toHaveLength(2);
    const targetFav = loaded.presets.find((p) => p.name === "輪郭やわらか補正");
    expect(targetFav).toBeDefined();
    const withFav = toggleLiquifyPresetFavorite(loaded.presets, targetFav?.id ?? "");
    const sorted = filterAndSortLiquifyPresets(withFav, { query: "", favoriteOnly: false });
    expect(sorted[0].name).toBe("輪郭やわらか補正");
    expect(sorted[0].favorite).toBe(true);

    // メモ語句検索と★のみ絞込
    expect(
      filterAndSortLiquifyPresets(withFav, { query: "ボトル", favoriteOnly: false }),
    ).toHaveLength(1);
    expect(filterAndSortLiquifyPresets(withFav, { query: "", favoriteOnly: true })).toHaveLength(1);
    expect(
      filterAndSortLiquifyPresets(withFav, { query: "該当なし", favoriteOnly: false }),
    ).toHaveLength(0);

    // 削除
    const deleted = deleteLiquifyPreset(withFav, targetFav?.id ?? "");
    expect(deleted).toHaveLength(1);
    expect(deleted[0].name).toBe("商品エッジ引き締め");

    // 破損データから安全に初期復旧する
    storage.setItem(LIQUIFY_PRESETS_STORAGE_KEY, "{broken-json");
    const recovered = loadLiquifyPresetsFromStorage(storage);
    expect(recovered.recovered).toBe(true);
    expect(recovered.presets).toEqual([]);
  });

  it("シナリオ 2: ディープコピー貼付の参照分離、一時無効状態を保持した適用と2案差分カウント、最大50段の双方向Undo/Redoが機能する", () => {
    const original = makeSampleSettings();
    const copied = cloneLiquifySettings(original);
    // 元のストロークを変更してもコピー控えが汚染されない
    (original.config.strokes[0] as { strength: number }).strength = 10;
    expect(copied.config.strokes[0].strength).toBe(72);

    // 一時無効（enabled: false）状態を保持したまま別設定を適用できる
    const bypassedApplied = applySettingsPreservingEnabled(copied, false);
    expect(bypassedApplied.config.enabled).toBe(false);
    expect(bypassedApplied.config.strokes).toHaveLength(1);

    // 2案の差分項目数（mode, radius, intensity, pinEdges, strokes 等）
    const variantB: LiquifyRecipeSettings = {
      ...cloneLiquifySettings(copied),
      mode: "twirl_cw",
      radius: 0.36,
      config: {
        ...cloneLiquifySettings(copied).config,
        intensity: 60,
        pinEdges: false,
      },
    };
    expect(countLiquifySettingsDiff(copied, copied)).toBe(0);
    expect(countLiquifySettingsDiff(copied, variantB)).toBe(4);

    // 双方向 Undo / Redo（上限 50 段）
    let hist = createLiquifyHistory(makeSampleSettings({ strength: 10 }));
    for (let i = 1; i <= LIQUIFY_HISTORY_LIMIT + 10; i += 1) {
      hist = pushLiquifyHistory(hist, makeSampleSettings({ strength: Math.min(100, 10 + i) }));
    }
    expect(hist.past.length).toBe(LIQUIFY_HISTORY_LIMIT);
    const undone = undoLiquifyHistory(hist);
    expect(undone).not.toBeNull();
    expect(undone?.history.future).toHaveLength(1);
    const redone = undone ? redoLiquifyHistory(undone.history) : null;
    expect(redone).not.toBeNull();
    expect(redone?.value.strength).toBe(hist.present.strength);
  });

  it("シナリオ 3: JSON設定パック書き出しの0件ガード・内部ID非露出と、読み込み時の重複3方針・数値/列挙/制御文字サニタイズ・破損防御が機能する", () => {
    // 0件時は書き出し抑止
    const emptyExp = exportLiquifyPresetsJson([]);
    expect(emptyExp.ok).toBe(false);
    expect(emptyExp.json).toBe("");

    // 書き出しJSONに内部IDやstroke IDが一切含まれない
    const saved = saveCustomLiquifyPreset([], {
      name: "共有テスト設定",
      memo: "チーム共有用",
      settings: makeSampleSettings(),
    });
    const exported = exportLiquifyPresetsJson(saved.nextPresets);
    expect(exported.ok).toBe(true);
    expect(exported.json).toContain(LIQUIFY_PRESET_PACK_SCHEMA);
    expect(exported.json).not.toMatch(/"id"\s*:/);
    expect(exported.json).not.toMatch(/liq_|custom_|preset_/);

    // 重複3方針（skip / overwrite / rename）
    const skipRes = importLiquifyPresetsJson(saved.nextPresets, exported.json, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skipped).toBe(1);
    expect(skipRes.nextPresets).toHaveLength(1);

    const overwriteRes = importLiquifyPresetsJson(
      saved.nextPresets,
      exported.json.replace("チーム共有用", "更新後メモ"),
      "overwrite",
    );
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(1);
    expect(overwriteRes.nextPresets[0].memo).toBe("更新後メモ");

    const renameRes = importLiquifyPresetsJson(saved.nextPresets, exported.json, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.added).toBe(1);
    expect(renameRes.nextPresets).toHaveLength(2);
    expect(renameRes.nextPresets.some((p) => p.name === "共有テスト設定 (2)")).toBe(true);

    // 範囲外数値・不正ブラシ種別・制御文字のサニタイズ
    const dirtyJson = JSON.stringify({
      schema: LIQUIFY_PRESET_PACK_SCHEMA,
      presets: [
        {
          name: "補正\u0007パック\n名前",
          memo: "メモ\u001b制御文字",
          mode: "invalid_mode",
          radius: 99,
          strength: -50,
          intensity: 999,
          pinEdges: "bad",
          strokes: [
            { mode: "bloat", x: 5, y: -2, dx: 9, dy: -9, radius: 0.001, strength: 500 },
            { mode: "unknown", x: 0.5, y: 0.5, dx: 0, dy: 0, radius: 0.2, strength: 50 },
          ],
        },
      ],
    });
    const cleanRes = importLiquifyPresetsJson([], dirtyJson, "skip");
    expect(cleanRes.ok).toBe(true);
    const imported = cleanRes.nextPresets[0];
    expect(imported.name).toBe("補正パック 名前");
    expect(imported.memo).toBe("メモ制御文字");
    expect(imported.settings.mode).toBe("push");
    expect(imported.settings.radius).toBe(0.5);
    expect(imported.settings.strength).toBe(1);
    expect(imported.settings.config.intensity).toBe(100);
    expect(imported.settings.config.strokes).toHaveLength(1);
    expect(imported.settings.config.strokes[0].x).toBe(1);
    expect(imported.settings.config.strokes[0].y).toBe(0);
    expect(imported.settings.config.strokes[0].dx).toBe(0.5);
    expect(imported.settings.config.strokes[0].dy).toBe(-0.5);
    expect(imported.settings.config.strokes[0].radius).toBe(0.04);
    expect(imported.settings.config.strokes[0].strength).toBe(100);

    // 破損JSON・不正スキーマ防御
    expect(importLiquifyPresetsJson(saved.nextPresets, "{broken", "skip").ok).toBe(false);
    expect(
      importLiquifyPresetsJson(saved.nextPresets, JSON.stringify({ schema: "wrong.v1" }), "skip")
        .ok,
    ).toBe(false);
  });

  it("シナリオ 4: LiquifyPanel の描画が既存契約（単一リセット・1手戻す・純日本語）とトークン衛生を完全維持している", () => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    const saved = saveCustomLiquifyPreset([], {
      name: "輪郭仕上げ定番",
      memo: "ポートレート用",
      favorite: true,
      settings: makeSampleSettings(),
    });
    saveLiquifyPresetsToStorage(saved.nextPresets, storage);

    const html = renderToStaticMarkup(
      createElement(LiquifyPanel, {
        config: makeSampleSettings().config,
        layerName: "人物ポートレート.png",
        onChange: () => {},
      }),
    );

    // 既存契約維持
    expect(html.match(/data-testid="[^"]*\breset\b[^"]*"/g)).toEqual([
      'data-testid="liquify-reset-button"',
    ]);
    expect(html.match(/>リセット</g)).toEqual([">リセット<"]);
    expect(html).toContain('data-testid="liquify-undo-stroke-button"');
    expect(html).toContain('data-testid="liquify-presets-details"');
    expect(html).toContain('data-testid="liquify-ops-bar"');
    expect(html).toContain('data-testid="liquify-custom-presets-details"');
    expect(html).toContain("輪郭仕上げ定番");
    expect(html).toContain("表示 1 / 1 件");
    expect(html).not.toMatch(/liq_|custom_|preset_/);

    // トークン衛生チェック（ソース走査）
    const panelSrc = fs.readFileSync(
      path.resolve(__dirname, "../features/photo/LiquifyPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(panelSrc).not.toMatch(/(?<!enabled:)hover:brightness-/);
  });
});
