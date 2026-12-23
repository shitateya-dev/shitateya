import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { ToneCurveEditor } from "../features/inspector/ToneCurveEditor";
import {
  applyToneCurvePreset,
  createDefaultToneCurve,
  type ToneCurveState,
} from "../features/inspector/toneCurveMath";
import {
  diffToneCurveChannels,
  exportToneCurvePresetsToJson,
  filterAndSortToneCurvePresets,
  getToneCurvePresetStoreSnapshot,
  importToneCurvePresetsFromJson,
  sanitizeCurvePoints,
  TONE_CURVE_PRESET_PACK_SCHEMA,
  TONE_CURVE_PRESET_STORAGE_KEY,
  toneCurvePresetActions,
} from "../features/inspector/toneCurvePresetStore";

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

describe("Issue #759: トーンカーブ ライト表示コントラスト修正・自作4ch管理・コピー貼付・A/B比較・JSON共有 シナリオ", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    toneCurvePresetActions.resetAllForTests();
  });

  it("シナリオ 1: 選択中 RGB/R/G/B チャンネルボタンは固定 #e6e8ec を使わずテーマ連動トークンで描画され disabled:opacity-35 を持たない", () => {
    const html = renderToStaticMarkup(
      createElement(ToneCurveEditor, {
        curve: applyToneCurvePreset(createDefaultToneCurve(), "r", "s_contrast"),
        defaultExchangeOpen: true,
      }),
    );

    const tablistMatch = html.match(/<div role="tablist"[\s\S]*?<\/div>/);
    expect(tablistMatch).not.toBeNull();
    const tablistHtml = tablistMatch?.[0] ?? "";
    expect(tablistHtml).not.toContain("#e6e8ec");
    expect(tablistHtml).not.toContain("color:");
    expect(tablistHtml).toContain("text-[var(--text-primary)]");
    expect(html).not.toContain("disabled:opacity-35");
    expect(html).toContain('data-testid="tone-curve-quick-ops-bar"');
    expect(html).toContain('data-testid="tone-curve-custom-presets-section"');
    expect(html).toContain('data-testid="tone-curve-exchange-drawer"');
  });

  it("シナリオ 2: 自作 4ch カーブ保存・お気に入り先頭固定・検索・既定3名保護・永続化＆破損復旧", () => {
    const custom: ToneCurveState = {
      rgb: [
        { x: 0, y: 8 },
        { x: 64, y: 48 },
        { x: 192, y: 210 },
        { x: 255, y: 248 },
      ],
      r: [
        { x: 0, y: 0 },
        { x: 128, y: 142 },
        { x: 255, y: 255 },
      ],
      g: [
        { x: 0, y: 0 },
        { x: 255, y: 255 },
      ],
      b: [
        { x: 0, y: 12 },
        { x: 128, y: 118 },
        { x: 255, y: 240 },
      ],
    };

    expect(toneCurvePresetActions.savePreset({ name: "  ", curve: custom }).ok).toBe(false);
    for (const reserved of ["S字コントラスト", "フェード黒持ち上げ", "リセット"]) {
      expect(toneCurvePresetActions.savePreset({ name: reserved, curve: custom }).ok).toBe(false);
    }

    const savedA = toneCurvePresetActions.savePreset({
      name: "シネマ暖色コントラスト",
      note: "人物バナー・夕景向け",
      curve: custom,
      favorite: true,
    });
    expect(savedA.ok).toBe(true);
    expect(
      toneCurvePresetActions.savePreset({ name: " シネマ暖色コントラスト ", curve: custom }).ok,
    ).toBe(false);

    toneCurvePresetActions.savePreset({
      name: "クールハイキー",
      note: "商品撮影用",
      curve: applyToneCurvePreset(createDefaultToneCurve(), "rgb", "fade_lift"),
    });

    toneCurvePresetActions.reloadFromStorage();
    const snap = getToneCurvePresetStoreSnapshot();
    expect(snap.presets).toHaveLength(2);
    expect(snap.favoriteIds).toEqual([savedA.preset?.id]);
    expect(filterAndSortToneCurvePresets(snap.presets, snap.favoriteIds, "", false)[0].name).toBe(
      "シネマ暖色コントラスト",
    );
    expect(
      filterAndSortToneCurvePresets(snap.presets, snap.favoriteIds, "夕景", false),
    ).toHaveLength(1);
    expect(filterAndSortToneCurvePresets(snap.presets, snap.favoriteIds, "", true)).toHaveLength(1);

    // 破損 JSON & 孤立お気に入り復旧
    globalThis.localStorage.setItem(TONE_CURVE_PRESET_STORAGE_KEY, "{broken");
    toneCurvePresetActions.reloadFromStorage();
    expect(getToneCurvePresetStoreSnapshot().presets).toHaveLength(0);

    globalThis.localStorage.setItem(
      TONE_CURVE_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        presets: [
          {
            id: "keep-1",
            name: "復旧カーブ",
            note: "",
            curve: { rgb: [{ x: 120, y: 999 }] },
          },
        ],
        favoriteIds: ["keep-1", "orphan-999"],
      }),
    );
    toneCurvePresetActions.reloadFromStorage();
    const recovered = getToneCurvePresetStoreSnapshot();
    expect(recovered.presets).toHaveLength(1);
    expect(recovered.presets[0].curve.rgb).toEqual([
      { x: 0, y: 0 },
      { x: 120, y: 255 },
      { x: 255, y: 255 },
    ]);
    expect(recovered.favoriteIds).toEqual(["keep-1"]);
  });

  it("シナリオ 3: 一括コピー＆貼付（ディープコピー）および差分チャンネル数計算", () => {
    expect(toneCurvePresetActions.pasteCurve()).toBeNull();
    const source = applyToneCurvePreset(createDefaultToneCurve(), "r", "s_contrast");
    toneCurvePresetActions.copyCurve(source);

    const pasted = toneCurvePresetActions.pasteCurve();
    expect(pasted).not.toBeNull();
    expect(pasted?.r).toEqual(source.r);
    pasted?.r.push({ x: 100, y: 120 });
    expect(getToneCurvePresetStoreSnapshot().clipboard?.r).toHaveLength(source.r.length);

    expect(diffToneCurveChannels(createDefaultToneCurve(), source)).toEqual(["r"]);
  });

  it("シナリオ 4: JSON パック書出（0件ガード・内部ID非露出）と重複3方針・座標サニタイズ・破損防御", () => {
    expect(exportToneCurvePresetsToJson([], []).ok).toBe(false);

    const saved = toneCurvePresetActions.savePreset({
      name: "夕景トーン",
      note: "暖色強め",
      curve: applyToneCurvePreset(createDefaultToneCurve(), "rgb", "s_contrast"),
      favorite: true,
    });
    toneCurvePresetActions.savePreset({
      name: "マット黒",
      note: "レトロ調",
      curve: applyToneCurvePreset(createDefaultToneCurve(), "rgb", "fade_lift"),
    });

    const exported = toneCurvePresetActions.exportToJson();
    expect(exported.ok).toBe(true);
    expect(exported.count).toBe(2);
    expect(exported.json).toContain(TONE_CURVE_PRESET_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("tc-");
    expect(exported.json).not.toContain(TONE_CURVE_PRESET_STORAGE_KEY);

    expect(importToneCurvePresetsFromJson("{bad", [], [], "skip").ok).toBe(false);
    expect(importToneCurvePresetsFromJson(JSON.stringify({ presets: [] }), [], [], "skip").ok).toBe(
      false,
    );

    // 非昇順・重複x・範囲外・端点欠落のサニタイズ
    const sanitized = sanitizeCurvePoints([
      { x: 200, y: 300 },
      { x: 100, y: -20 },
      { x: 100, y: 110 },
      "invalid",
    ]);
    expect(sanitized.sanitized).toBe(true);
    expect(sanitized.points).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 110 },
      { x: 200, y: 255 },
      { x: 255, y: 255 },
    ]);

    const mixedPack = JSON.stringify({
      schema: TONE_CURVE_PRESET_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          name: "夕景トーン",
          note: "上書き版",
          favorite: false,
          curve: { rgb: [{ x: 128, y: 400 }] },
        },
        {
          name: "S字コントラスト",
          note: "既定名衝突",
          curve: {
            rgb: [
              { x: 0, y: 0 },
              { x: 255, y: 255 },
            ],
          },
        },
        { name: "壊れた曲線", curve: {} },
        "not-an-object",
      ],
    });

    const snap = getToneCurvePresetStoreSnapshot();
    const skipRes = importToneCurvePresetsFromJson(
      mixedPack,
      snap.presets,
      snap.favoriteIds,
      "skip",
    );
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.defaultConflictCount).toBe(1);
    expect(skipRes.invalidCount).toBe(2);
    expect(skipRes.sanitizedCount).toBe(1);

    const overwriteRes = importToneCurvePresetsFromJson(
      mixedPack,
      snap.presets,
      snap.favoriteIds,
      "overwrite",
    );
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.defaultConflictCount).toBe(1);
    expect(overwriteRes.renamedCount).toBe(1);
    const updated = overwriteRes.presets.find((p) => p.name === "夕景トーン");
    expect(updated?.id).toBe(saved.preset?.id);
    expect(updated?.note).toBe("上書き版");
    expect(updated?.curve.rgb).toEqual([
      { x: 0, y: 0 },
      { x: 128, y: 255 },
      { x: 255, y: 255 },
    ]);
    expect(overwriteRes.favoriteIds).toContain(saved.preset?.id);

    const renameRes = importToneCurvePresetsFromJson(
      mixedPack,
      snap.presets,
      snap.favoriteIds,
      "rename",
    );
    expect(renameRes.renamedCount).toBe(2);
    expect(renameRes.presets.some((p) => p.name === "夕景トーン (2)")).toBe(true);
    expect(renameRes.presets.some((p) => p.name === "S字コントラスト (2)")).toBe(true);
  });
});
