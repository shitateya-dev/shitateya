import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { ColorCurvesPanel } from "../features/timeline/ColorCurvesPanel";
import {
  buildColorCurvesPresetSpec,
  COLOR_CURVES_PRESETS,
  createDefaultColorCurvesSpec,
} from "../features/timeline/colorCurvesEngine";
import {
  COLOR_CURVES_PRESET_PACK_SCHEMA,
  COLOR_CURVES_PRESET_STORAGE_KEY,
  colorCurvesPresetActions,
  diffColorCurveChannels,
  filterAndSortColorCurvesPresets,
  getColorCurvesPresetStoreSnapshot,
  matchColorCurvesPresetId,
  sanitizeColorCurvesSpecWithStats,
} from "../features/timeline/colorCurvesPresetStore";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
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

describe("Issue #800: 色相・彩度・輝度カーブの自作ルック・コピー貼付・2案比較・共有 シナリオ", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    colorCurvesPresetActions.resetAllForTests();
  });

  it("シナリオ 1: 自作4系統ルック保存・お気に入り先頭固定・検索・既定5種保護・永続化と破損復旧", () => {
    const teal = buildColorCurvesPresetSpec("teal_orange_cinema");

    expect(colorCurvesPresetActions.savePreset({ name: "  ", spec: teal }).ok).toBe(false);
    for (const preset of COLOR_CURVES_PRESETS) {
      expect(colorCurvesPresetActions.savePreset({ name: preset.label, spec: teal }).ok).toBe(
        false,
      );
    }

    const savedA = colorCurvesPresetActions.savePreset({
      name: "夜景ネオン青強調",
      note: "街景・ビル群",
      spec: teal,
      favorite: false,
    });
    expect(savedA.ok).toBe(true);
    expect(colorCurvesPresetActions.savePreset({ name: "夜景ネオン青強調", spec: teal }).ok).toBe(
      false,
    );

    const sky = buildColorCurvesPresetSpec("deep_sky_blue");
    const savedB = colorCurvesPresetActions.savePreset({
      name: "番組OP爽やか青空",
      note: "オープニング固定",
      spec: sky,
      favorite: true,
    });
    expect(savedB.ok).toBe(true);

    // 永続化再読込＋孤立お気に入り除外
    const raw = JSON.parse(localStorage.getItem(COLOR_CURVES_PRESET_STORAGE_KEY) ?? "{}");
    raw.favoriteIds = ["cc-orphan-id", ...raw.favoriteIds];
    localStorage.setItem(COLOR_CURVES_PRESET_STORAGE_KEY, JSON.stringify(raw));
    colorCurvesPresetActions.reloadFromStorage();
    const snap = getColorCurvesPresetStoreSnapshot();
    expect(snap.presets).toHaveLength(2);
    expect(snap.favoriteIds).not.toContain("cc-orphan-id");

    // お気に入り先頭固定 & 検索
    const sorted = filterAndSortColorCurvesPresets(snap.presets, snap.favoriteIds, "", false);
    expect(sorted[0].name).toBe("番組OP爽やか青空");
    const searched = filterAndSortColorCurvesPresets(
      snap.presets,
      snap.favoriteIds,
      "ビル群",
      false,
    );
    expect(searched).toHaveLength(1);
    expect(searched[0].name).toBe("夜景ネオン青強調");

    if (savedB.preset) {
      expect(colorCurvesPresetActions.deletePreset(savedB.preset.id)).toBe(true);
    }
    expect(getColorCurvesPresetStoreSnapshot().presets).toHaveLength(1);
    expect(getColorCurvesPresetStoreSnapshot().favoriteIds).toHaveLength(0);

    // 破損ストレージ復旧
    localStorage.setItem(COLOR_CURVES_PRESET_STORAGE_KEY, "{broken");
    colorCurvesPresetActions.reloadFromStorage();
    expect(getColorCurvesPresetStoreSnapshot().presets).toHaveLength(0);
  });

  it("シナリオ 2: ディープコピー＆貼付と既定5種選択強調の厳密一致判定", () => {
    const base = {
      enabled: true,
      presetId: null,
      hue_vs_hue: [{ x: 0.1, y: 0.2 }],
      hue_vs_sat: [{ x: 0.5, y: 0.35 }],
      hue_vs_lum: [],
      lum_vs_sat: [{ x: 0.2, y: -0.2 }],
    };
    colorCurvesPresetActions.copySpec(base);
    base.hue_vs_hue[0].y = -0.9;

    const pasted = colorCurvesPresetActions.pasteSpec();
    expect(pasted?.hue_vs_hue[0].y).toBe(0.2);

    const preset = buildColorCurvesPresetSpec("autumn_foliage");
    expect(matchColorCurvesPresetId(preset)).toBe("autumn_foliage");
    // 手動で制御点を変更したら presetId が残っていても誤強調しない
    const tampered = {
      ...preset,
      hue_vs_sat: [{ x: 0.1, y: 0.5 }],
    };
    expect(matchColorCurvesPresetId(tampered)).toBeNull();
    expect(diffColorCurveChannels(preset, tampered)).toEqual(["hue_vs_sat"]);
  });

  it("シナリオ 3: JSON 書出（0件ガード・内部ID非露出）と重複3方針・周期色相正規化・破損防御", () => {
    expect(colorCurvesPresetActions.exportToJson().ok).toBe(false);

    const saved = colorCurvesPresetActions.savePreset({
      name: "夕景ティール強調",
      note: "ドラマカット用",
      spec: buildColorCurvesPresetSpec("teal_orange_cinema"),
      favorite: true,
    });
    expect(saved.ok).toBe(true);

    const exported = colorCurvesPresetActions.exportToJson();
    expect(exported.ok).toBe(true);
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain(saved.preset?.id ?? "cc-");

    // 破損 / 非対応スキーマ防御
    expect(colorCurvesPresetActions.importFromJson("{bad", "skip").ok).toBe(false);
    expect(
      colorCurvesPresetActions.importFromJson(
        JSON.stringify({ schema: "other.schema", version: 1, presets: [] }),
        "skip",
      ).ok,
    ).toBe(false);

    // 周期色相 x の正規化・非周期 x のクランプ・y クランプ・非有限値・ソート・重複統合
    const sanitized = sanitizeColorCurvesSpecWithStats({
      enabled: true,
      hue_vs_hue: [
        { x: 1.25, y: 2.5 },
        { x: -0.2, y: -1.8 },
        { x: Number.NaN, y: 0 },
      ],
      lum_vs_sat: [
        { x: 1.4, y: 0.4 },
        { x: -0.3, y: -0.4 },
        { x: 0.5, y: 0.1 },
        { x: 0.5005, y: 0.2 },
      ],
    });
    expect(sanitized.spec.hue_vs_hue).toEqual([
      { x: 0.25, y: 1 },
      { x: 0.8, y: -1 },
    ]);
    expect(sanitized.spec.lum_vs_sat).toEqual([
      { x: 0, y: -0.4 },
      { x: 0.5005, y: 0.2 },
      { x: 1, y: 0.4 },
    ]);
    expect(sanitized.clampedCount).toBeGreaterThanOrEqual(6);

    const reservedLabel = COLOR_CURVES_PRESETS[0].label;
    const incoming = JSON.stringify({
      schema: COLOR_CURVES_PRESET_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          name: "夕景ティール強調",
          note: "共有版",
          spec: { enabled: true, hue_vs_sat: [{ x: 1.2, y: 0.3 }] },
        },
        {
          name: reservedLabel,
          note: "既定名衝突",
          spec: { enabled: true, hue_vs_hue: [{ x: 0.5, y: 0.1 }] },
        },
        {
          name: "新緑\u0007ブースト",
          note: "屋外向け",
          spec: { enabled: true, hue_vs_lum: [{ x: 0.3, y: 0.2 }] },
        },
      ],
    });

    const skipRes = colorCurvesPresetActions.importFromJson(incoming, "skip");
    expect(skipRes.added).toBe(1);
    expect(skipRes.skipped).toBe(2);
    expect(getColorCurvesPresetStoreSnapshot().presets.some((p) => p.name === "新緑ブースト")).toBe(
      true,
    );

    const overwriteRes = colorCurvesPresetActions.importFromJson(incoming, "overwrite");
    expect(overwriteRes.overwritten).toBe(2);
    expect(overwriteRes.skipped).toBe(1);
    expect(overwriteRes.clamped).toBe(1);
    const updated = getColorCurvesPresetStoreSnapshot().presets.find(
      (p) => p.name === "夕景ティール強調",
    );
    expect(updated?.id).toBe(saved.preset?.id);
    expect(getColorCurvesPresetStoreSnapshot().favoriteIds).toContain(saved.preset?.id);

    const renameRes = colorCurvesPresetActions.importFromJson(incoming, "rename");
    expect(renameRes.added).toBe(3);
  });

  it("シナリオ 4: パネル描画で操作バー・自作ルック・共有欄が表示され、禁則クラスと既定強調整合が厳守される", () => {
    const preset = buildColorCurvesPresetSpec("deep_sky_blue");
    const tampered = { ...preset, hue_vs_lum: [{ x: 0.4, y: 0.2 }] };
    const html = renderToStaticMarkup(
      createElement(ColorCurvesPanel, {
        spec: tampered,
        defaultExchangeOpen: true,
        onChange: () => {},
        onResetAll: () => {},
      }),
    );

    expect(html).toContain('data-testid="color-curves-quick-ops-bar"');
    expect(html).toContain('data-testid="color-curves-custom-presets-section"');
    expect(html).toContain('data-testid="color-curves-exchange-drawer"');
    expect(html).toContain('data-testid="color-curves-undo-btn"');
    expect(html).toContain('data-testid="color-curves-redo-btn"');
    expect(html).not.toMatch(/disabled:opacity-\d+/);
    expect(html).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(html).not.toContain("opacity-55");

    const deepSkyBtn =
      html.match(/<button[^>]*data-testid="color-curves-preset-deep_sky_blue"[^>]*>/)?.[0] ?? "";
    expect(deepSkyBtn).toContain('aria-pressed="false"');

    // 無効時は新設操作ボタンも無効
    const disabledHtml = renderToStaticMarkup(
      createElement(ColorCurvesPanel, {
        spec: createDefaultColorCurvesSpec(),
        disabled: true,
        defaultExchangeOpen: true,
        onChange: () => {},
        onResetAll: () => {},
      }),
    );
    for (const tid of [
      "color-curves-copy-btn",
      "color-curves-paste-btn",
      "color-curves-save-a-btn",
      "color-curves-preset-save-btn",
      "color-curves-exchange-toggle",
      "color-curves-import-json-btn",
    ]) {
      const tag =
        disabledHtml.match(new RegExp(`<button[^>]*data-testid="${tid}"[^>]*>`))?.[0] ?? "";
      expect(tag, `${tid} should be disabled`).toContain('disabled=""');
    }
  });
});
