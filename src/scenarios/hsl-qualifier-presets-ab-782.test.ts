import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { HslQualifierPanel } from "../features/timeline/HslQualifierPanel";
import {
  areHslQualifierConfigsEqual,
  buildHslQualifierPresetConfig,
  createDefaultHslQualifierConfig,
  diffHslQualifierFields,
  HSL_QUALIFIER_PRESETS,
  matchHslQualifierPresetId,
  sanitizeHslQualifierConfigWithStats,
} from "../features/timeline/hslQualifierEngine";
import {
  filterAndSortHslQualifierPresets,
  getHslQualifierPresetStoreSnapshot,
  HSL_QUALIFIER_PRESET_PACK_SCHEMA,
  HSL_QUALIFIER_PRESET_STORAGE_KEY,
  hslQualifierPresetActions,
} from "../features/timeline/hslQualifierPresetStore";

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

describe("Issue #782: 特定色キー色補正の自作設定管理・コピー貼付・2案比較・取り消し・共有 シナリオ", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    hslQualifierPresetActions.resetAllForTests();
  });

  it("シナリオ 1: 自作設定の保存・お気に入り先頭固定・検索・既定4種保護・永続化と破損復旧", () => {
    const sky = buildHslQualifierPresetConfig("sky_deep_blue");
    sky.showMatteOverlay = true;
    sky.grade.exposure = -0.45;

    // 既定4種名・空名の拒否
    expect(hslQualifierPresetActions.savePreset({ name: "  ", config: sky }).ok).toBe(false);
    for (const preset of HSL_QUALIFIER_PRESETS) {
      const blocked = hslQualifierPresetActions.savePreset({ name: preset.label, config: sky });
      expect(blocked.ok).toBe(false);
    }

    const savedA = hslQualifierPresetActions.savePreset({
      name: "企業ブルー強調",
      note: "ロゴ・商品紹介向け",
      config: sky,
      favorite: false,
    });
    expect(savedA.ok).toBe(true);
    // showMatteOverlay は保存時に必ず false へ正規化される
    expect(savedA.preset?.config.showMatteOverlay).toBe(false);

    // 重複名拒否
    expect(hslQualifierPresetActions.savePreset({ name: "企業ブルー強調", config: sky }).ok).toBe(
      false,
    );

    const skin = buildHslQualifierPresetConfig("skin_protect_grade");
    const savedB = hslQualifierPresetActions.savePreset({
      name: "夕景オレンジ肌色保護",
      note: "インタビュー夕景",
      config: skin,
      favorite: true,
    });
    expect(savedB.ok).toBe(true);

    // 永続化再読込＋孤立お気に入り除外
    const raw = JSON.parse(localStorage.getItem(HSL_QUALIFIER_PRESET_STORAGE_KEY) ?? "{}");
    raw.favoriteIds = ["hq-orphan-id", ...raw.favoriteIds];
    localStorage.setItem(HSL_QUALIFIER_PRESET_STORAGE_KEY, JSON.stringify(raw));
    hslQualifierPresetActions.reloadFromStorage();
    const snap = getHslQualifierPresetStoreSnapshot();
    expect(snap.presets).toHaveLength(2);
    expect(snap.favoriteIds).not.toContain("hq-orphan-id");

    // お気に入り先頭固定 & 検索絞り込み
    const sorted = filterAndSortHslQualifierPresets(snap.presets, snap.favoriteIds, "", false);
    expect(sorted[0].name).toBe("夕景オレンジ肌色保護");
    const searched = filterAndSortHslQualifierPresets(
      snap.presets,
      snap.favoriteIds,
      "ロゴ",
      false,
    );
    expect(searched).toHaveLength(1);
    expect(searched[0].name).toBe("企業ブルー強調");

    // 削除でお気に入りからも除去
    if (savedB.preset) {
      expect(hslQualifierPresetActions.deletePreset(savedB.preset.id)).toBe(true);
    }
    expect(getHslQualifierPresetStoreSnapshot().presets).toHaveLength(1);
    expect(getHslQualifierPresetStoreSnapshot().favoriteIds).toHaveLength(0);

    // 破損ストレージ復旧
    localStorage.setItem(HSL_QUALIFIER_PRESET_STORAGE_KEY, "{broken-json");
    hslQualifierPresetActions.reloadFromStorage();
    expect(getHslQualifierPresetStoreSnapshot().presets).toHaveLength(0);
  });

  it("シナリオ 2: ディープコピー＆貼付と showMatteOverlay 非干渉・既定4種一致判定", () => {
    const base = buildHslQualifierPresetConfig("foliage_vibrant");
    base.showMatteOverlay = true;
    hslQualifierPresetActions.copyConfig(base);

    // コピー後に元オブジェクトを変更しても影響しない（ディープコピー）
    base.hueCenterDeg = 300;
    base.grade.saturation = -0.9;

    const pasted = hslQualifierPresetActions.pasteConfig();
    expect(pasted).not.toBeNull();
    expect(pasted?.hueCenterDeg).toBe(115);
    expect(pasted?.grade.saturation).toBe(0.3);
    expect(pasted?.showMatteOverlay).toBe(false);

    // showMatteOverlay だけ異なっても等値・既定プリセット一致判定は一致する
    const withMatte = {
      ...buildHslQualifierPresetConfig("skin_protect_grade"),
      showMatteOverlay: true,
    };
    const withoutMatte = buildHslQualifierPresetConfig("skin_protect_grade");
    expect(matchHslQualifierPresetId(withMatte)).toBe("skin_protect_grade");
    expect(areHslQualifierConfigsEqual(withMatte, withoutMatte, { ignoreMatteOverlay: true })).toBe(
      true,
    );
    expect(diffHslQualifierFields(withMatte, withoutMatte, { ignoreMatteOverlay: true })).toEqual(
      [],
    );
    expect(diffHslQualifierFields(withMatte, withoutMatte)).toEqual(["showMatteOverlay"]);
  });

  it("シナリオ 3: JSON 書出（0件ガード・内部IDと showMatteOverlay 非露出）と重複3方針・範囲補正・破損防御", () => {
    expect(hslQualifierPresetActions.exportToJson().ok).toBe(false);

    const preset = buildHslQualifierPresetConfig("crimson_accent");
    preset.showMatteOverlay = true;
    const saved = hslQualifierPresetActions.savePreset({
      name: "ブランド赤強調",
      note: "キャンペーン動画用",
      config: preset,
      favorite: true,
    });
    expect(saved.ok).toBe(true);

    const exported = hslQualifierPresetActions.exportToJson();
    expect(exported.ok).toBe(true);
    expect(exported.count).toBe(1);
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain(saved.preset?.id ?? "hq-");
    expect(exported.json).not.toContain("showMatteOverlay");

    // 破損 JSON / 非対応スキーマ防御
    expect(hslQualifierPresetActions.importFromJson("{bad", "skip").ok).toBe(false);
    expect(
      hslQualifierPresetActions.importFromJson(
        JSON.stringify({ schema: "other.schema", version: 1, presets: [] }),
        "skip",
      ).ok,
    ).toBe(false);

    // 数値範囲外サニタイズ & min > max 逆転補正
    const sanitized = sanitizeHslQualifierConfigWithStats({
      enabled: true,
      hueCenterDeg: -30,
      hueWidthDeg: 400,
      hueSoftnessDeg: -5,
      satMin: 0.8,
      satMax: 0.2,
      satSoftness: 2,
      lumMin: -0.2,
      lumMax: 1.5,
      lumSoftness: 0.1,
      invert: true,
      showMatteOverlay: true,
      grade: {
        hueShiftDeg: 999,
        saturation: -5,
        exposure: 10,
        temperature: 4,
      },
    });
    expect(sanitized.config.hueCenterDeg).toBe(330);
    expect(sanitized.config.hueWidthDeg).toBe(180);
    expect(sanitized.config.hueSoftnessDeg).toBe(0);
    expect(sanitized.config.satMin).toBeLessThanOrEqual(sanitized.config.satMax);
    expect(sanitized.config.lumMin).toBe(0);
    expect(sanitized.config.lumMax).toBe(1);
    expect(sanitized.config.showMatteOverlay).toBe(false);
    expect(sanitized.config.grade.hueShiftDeg).toBe(180);
    expect(sanitized.config.grade.saturation).toBe(-1);
    expect(sanitized.config.grade.exposure).toBe(2);
    expect(sanitized.config.grade.temperature).toBe(1);
    expect(sanitized.clampedCount).toBeGreaterThanOrEqual(5);

    const incomingPack = JSON.stringify({
      schema: HSL_QUALIFIER_PRESET_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          name: "ブランド赤強調",
          note: "共有版メモ",
          config: { enabled: true, hueCenterDeg: 420, hueWidthDeg: 40, grade: { exposure: 0.2 } },
        },
        {
          name: "肌色を整える",
          note: "既定名衝突",
          config: { enabled: true, hueCenterDeg: 25 },
        },
        {
          name: "夕景\u0007ゴールド",
          note: "新規項目",
          config: { enabled: true, hueCenterDeg: 38, grade: { temperature: 0.25 } },
        },
      ],
    });

    // skip: 既定名衝突と重複はスキップ（スキップ対象の範囲外値は件数に加えない）
    const skipRes = hslQualifierPresetActions.importFromJson(incomingPack, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.added).toBe(1);
    expect(skipRes.skipped).toBe(2);
    expect(skipRes.clamped).toBe(0);
    expect(
      getHslQualifierPresetStoreSnapshot().presets.some((p) => p.name === "夕景ゴールド"),
    ).toBe(true);

    // overwrite: 既存2件（ブランド赤強調・直前追加済みの夕景ゴールド）を更新しつつIDとお気に入りを維持、既定名は保護スキップ
    const overwriteRes = hslQualifierPresetActions.importFromJson(incomingPack, "overwrite");
    expect(overwriteRes.overwritten).toBe(2);
    expect(overwriteRes.skipped).toBe(1);
    expect(overwriteRes.clamped).toBe(1);
    const updated = getHslQualifierPresetStoreSnapshot().presets.find(
      (p) => p.name === "ブランド赤強調",
    );
    expect(updated?.id).toBe(saved.preset?.id);
    expect(updated?.note).toBe("共有版メモ");
    expect(getHslQualifierPresetStoreSnapshot().favoriteIds).toContain(saved.preset?.id);

    // rename: 別名追加で既定名衝突も保存可能
    const renameRes = hslQualifierPresetActions.importFromJson(incomingPack, "rename");
    expect(renameRes.added).toBe(3);
    expect(renameRes.summary).toContain("追加 3件");
  });

  it("シナリオ 4: パネル描画で操作バー・自作設定・共有欄が表示され、禁則クラスと既定ハイライトが厳守される", () => {
    const config = {
      ...buildHslQualifierPresetConfig("sky_deep_blue"),
      showMatteOverlay: true,
    };
    const html = renderToStaticMarkup(
      createElement(HslQualifierPanel, {
        config,
        defaultExchangeOpen: true,
        onChange: () => {},
        onReset: () => {},
      }),
    );

    expect(html).toContain('data-testid="hsl-qualifier-quick-ops-bar"');
    expect(html).toContain('data-testid="hsl-qualifier-custom-presets-section"');
    expect(html).toContain('data-testid="hsl-qualifier-exchange-drawer"');
    expect(html).not.toMatch(/disabled:opacity-\d+/);
    expect(html).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(html).not.toContain("opacity-55");
    expect(html).not.toContain("text-amber-200");

    const skyBtn =
      html.match(/<button[^>]*data-testid="hsl-qualifier-preset-sky_deep_blue"[^>]*>/)?.[0] ?? "";
    const skinBtn =
      html.match(/<button[^>]*data-testid="hsl-qualifier-preset-skin_protect_grade"[^>]*>/)?.[0] ??
      "";
    expect(skyBtn).toContain('aria-pressed="true"');
    expect(skinBtn).toContain('aria-pressed="false"');

    // 無効時は新設ボタンも disabled 付与
    const disabledHtml = renderToStaticMarkup(
      createElement(HslQualifierPanel, {
        config: createDefaultHslQualifierConfig(),
        disabled: true,
        defaultExchangeOpen: true,
        onChange: () => {},
        onReset: () => {},
      }),
    );
    for (const tid of [
      "hsl-qualifier-copy-btn",
      "hsl-qualifier-paste-btn",
      "hsl-qualifier-undo-btn",
      "hsl-qualifier-redo-btn",
      "hsl-qualifier-save-a-btn",
      "hsl-qualifier-preset-save-btn",
      "hsl-qualifier-exchange-toggle",
      "hsl-qualifier-import-json-btn",
    ]) {
      const tag =
        disabledHtml.match(new RegExp(`<button[^>]*data-testid="${tid}"[^>]*>`))?.[0] ?? "";
      expect(tag, `${tid} should be disabled`).toContain('disabled=""');
    }
  });
});
