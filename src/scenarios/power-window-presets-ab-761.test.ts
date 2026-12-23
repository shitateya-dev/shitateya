import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { PowerWindowPanel } from "../features/timeline/PowerWindowPanel";
import {
  arePowerWindowConfigsEqual,
  arePowerWindowCoreConfigsEqual,
  buildPowerWindowPresetConfig,
  countPowerWindowDiffFields,
  matchPowerWindowPresetId,
  POWER_WINDOW_PRESETS,
} from "../features/timeline/powerWindowEngine";
import {
  exportPowerWindowPresetPackJson,
  filterPowerWindowPresets,
  getPowerWindowPresetStoreState,
  POWER_WINDOW_PACK_SCHEMA,
  POWER_WINDOW_PRESETS_STORAGE_KEY,
  powerWindowPresetActions,
} from "../features/timeline/powerWindowPresetStore";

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

describe("部分色補正ウィンドウの自作設定管理・横断コピー貼付・2案比較・取り消し・共有 (Issue #761)", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    powerWindowPresetActions.resetStoreForTests(true);
  });

  it("シナリオ 1: 自作マスク設定の保存・メモ・お気に入り固定・検索・削除・既定4種保護・孤立ID除外・破損復旧", () => {
    const base = buildPowerWindowPresetConfig("face_spotlight");

    // 空白名・既定4種名衝突の拒否
    expect(powerWindowPresetActions.savePreset("   ", "メモ", base).ok).toBe(false);
    for (const builtIn of POWER_WINDOW_PRESETS) {
      expect(powerWindowPresetActions.savePreset(` ${builtIn.label} `, "衝突", base).ok).toBe(
        false,
      );
    }

    // 2件保存＆重複名拒否
    const s1 = powerWindowPresetActions.savePreset("対談・左人物スポット", "スタジオ引き構図", {
      ...base,
      centerX: 0.32,
    });
    expect(s1.ok).toBe(true);
    expect(powerWindowPresetActions.savePreset("  対談・左人物スポット  ", "重複", base).ok).toBe(
      false,
    );

    const s2 = powerWindowPresetActions.savePreset(
      "商品アップ・楕円強調",
      "外周弱減光向け",
      buildPowerWindowPresetConfig("cinema_vignette"),
    );
    expect(s2.ok).toBe(true);
    const id2 = s2.preset?.id ?? "";
    expect(powerWindowPresetActions.toggleFavorite(id2)).toBe(true);

    // お気に入り先頭固定・絞込・検索
    expect(
      filterPowerWindowPresets(getPowerWindowPresetStoreState().presets, "", false).map(
        (p) => p.name,
      ),
    ).toEqual(["商品アップ・楕円強調", "対談・左人物スポット"]);
    expect(
      filterPowerWindowPresets(getPowerWindowPresetStoreState().presets, "", true).map(
        (p) => p.name,
      ),
    ).toEqual(["商品アップ・楕円強調"]);
    expect(
      filterPowerWindowPresets(getPowerWindowPresetStoreState().presets, "引き構図", false).map(
        (p) => p.name,
      ),
    ).toEqual(["対談・左人物スポット"]);

    // 永続化・再読込（孤立 favoriteIds 自動除外）
    const saved = JSON.parse(
      globalThis.localStorage.getItem(POWER_WINDOW_PRESETS_STORAGE_KEY) ?? "{}",
    ) as { favoriteIds?: string[] };
    saved.favoriteIds = [...(saved.favoriteIds ?? []), "orphan_id"];
    globalThis.localStorage.setItem(POWER_WINDOW_PRESETS_STORAGE_KEY, JSON.stringify(saved));

    powerWindowPresetActions.resetStoreForTests(false);
    powerWindowPresetActions.hydrateFromStorage();
    const restored = getPowerWindowPresetStoreState().presets;
    expect(restored).toHaveLength(2);
    expect(restored[0].name).toBe("商品アップ・楕円強調");
    expect(restored[0].favorite).toBe(true);

    // 既定4種IDは削除不能、自作は削除可
    expect(powerWindowPresetActions.deletePreset(POWER_WINDOW_PRESETS[0].id)).toBe(false);
    expect(powerWindowPresetActions.deletePreset(restored[0].id)).toBe(true);
    expect(getPowerWindowPresetStoreState().presets).toHaveLength(1);

    // 破損 JSON 安全復旧
    globalThis.localStorage.setItem(POWER_WINDOW_PRESETS_STORAGE_KEY, "{broken-json");
    powerWindowPresetActions.hydrateFromStorage();
    expect(getPowerWindowPresetStoreState().presets).toEqual([]);
  });

  it("シナリオ 2: クリップ横断コピー＆貼付のディープコピー独立性・未コピー無効・既定ボタンハイライト整合", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(PowerWindowPanel, {
        config: buildPowerWindowPresetConfig("face_spotlight"),
        onChange: () => {},
        onReset: () => {},
      }),
    );
    expect(emptyHtml).toMatch(/data-testid="power-window-paste-btn"[^>]*disabled=""/);
    expect(emptyHtml).toContain("disabled:text-[var(--select-fg-disabled)]");
    expect(emptyHtml).not.toMatch(/disabled:opacity-\d+/);
    expect(emptyHtml).toMatch(
      /data-testid="power-window-preset-face_spotlight"[^>]*aria-pressed="true"/,
    );
    expect(emptyHtml).toMatch(
      /data-testid="power-window-preset-cinema_vignette"[^>]*aria-pressed="false"/,
    );

    const src = buildPowerWindowPresetConfig("sky_gradient");
    powerWindowPresetActions.copyConfig(src);
    src.grade.exposure = 1.5; // mutate caller object after copy
    expect(getPowerWindowPresetStoreState().clipboard?.config.grade.exposure).toBe(-0.55);

    const custom = { ...buildPowerWindowPresetConfig("sky_gradient"), centerY: 0.2 };
    expect(matchPowerWindowPresetId(custom)).toBeNull();
    const customHtml = renderToStaticMarkup(
      createElement(PowerWindowPanel, {
        config: custom,
        onChange: () => {},
        onReset: () => {},
      }),
    );
    for (const p of POWER_WINDOW_PRESETS) {
      expect(customHtml).toMatch(
        new RegExp(`data-testid="power-window-preset-${p.id}"[^>]*aria-pressed="false"`),
      );
    }
  });

  it("シナリオ 3: showMaskOverlay 非干渉・差分項目数・既定一致判定", () => {
    const a = buildPowerWindowPresetConfig("product_focus");
    const aWithOverlay = { ...a, showMaskOverlay: true };

    // showMaskOverlay だけはコア等値・差分0・プリセット一致を壊さない
    expect(arePowerWindowCoreConfigsEqual(a, aWithOverlay)).toBe(true);
    expect(arePowerWindowConfigsEqual(a, aWithOverlay)).toBe(false);
    expect(countPowerWindowDiffFields(a, aWithOverlay)).toBe(0);
    expect(matchPowerWindowPresetId(aWithOverlay)).toBe("product_focus");

    const b = {
      ...a,
      shape: "oval" as const,
      invert: true,
      grade: { ...a.grade, exposure: -0.6 },
    };
    expect(countPowerWindowDiffFields(a, b)).toBe(3);
    expect(matchPowerWindowPresetId(b)).toBeNull();
  });

  it("シナリオ 4: JSON 共有パック書出（0件ガード・内部ID非露出）と重複3方針・既定4種保護・範囲補正・破損防御", () => {
    expect(exportPowerWindowPresetPackJson().ok).toBe(false);

    const s1 = powerWindowPresetActions.savePreset(
      "スタジオ人物A",
      "定番スポット",
      buildPowerWindowPresetConfig("face_spotlight"),
    );
    expect(s1.ok).toBe(true);
    const id1 = s1.preset?.id ?? "";
    powerWindowPresetActions.toggleFavorite(id1);

    const exported = exportPowerWindowPresetPackJson();
    expect(exported.ok).toBe(true);
    expect(exported.json).toContain(POWER_WINDOW_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("pwp_");

    // 破損 JSON / スキーマ違い / 空配列を拒否
    expect(powerWindowPresetActions.importPresetPackJson("{bad", "skip").ok).toBe(false);
    expect(
      powerWindowPresetActions.importPresetPackJson(
        JSON.stringify({ schema: "other", presets: [] }),
        "skip",
      ).ok,
    ).toBe(false);
    expect(
      powerWindowPresetActions.importPresetPackJson(
        JSON.stringify({ schema: POWER_WINDOW_PACK_SCHEMA, presets: [] }),
        "skip",
      ).ok,
    ).toBe(false);
    expect(getPowerWindowPresetStoreState().presets).toHaveLength(1);

    const incoming = JSON.stringify({
      schema: POWER_WINDOW_PACK_SCHEMA,
      presets: [
        {
          name: "スタジオ人物A\u0007",
          note: "上書きメモ\n2行目",
          favorite: false,
          params: {
            shape: "triangle", // 不正 → oval 補正
            centerX: 1.5, // → 1 補正
            centerY: -0.2, // → 0 補正
            radiusX: 0.01, // → 0.05 補正
            radiusY: 2.0, // → 1 補正
            rotationDeg: 360, // → 180 補正
            feather: 5, // → 0.8 補正
            invert: "yes", // 不正型 → false 補正
            grade: {
              exposure: 10, // → 2 補正
              contrast: -5, // → -1 補正
              saturation: 3, // → 1 補正
              temperature: -2, // → -1 補正
            },
          },
        },
        {
          name: POWER_WINDOW_PRESETS[0].label, // 既定名衝突 → 上書きでも別名追加保護
          note: "既定保護テスト",
          favorite: false,
          params: {
            shape: "oval",
            centerX: 0.5,
            centerY: 0.5,
            radiusX: 0.25,
            radiusY: 0.3,
            rotationDeg: 0,
            feather: 0.25,
            invert: false,
            grade: { exposure: 0.3, contrast: 0, saturation: 0, temperature: 0 },
          },
        },
        {
          name: "新規空グラデ",
          note: "夕空用",
          favorite: true,
          params: {
            shape: "linear",
            centerX: 0.5,
            centerY: 0.35,
            radiusX: 0.5,
            radiusY: 0.35,
            rotationDeg: 0,
            feather: 0.3,
            invert: false,
            grade: { exposure: -0.5, contrast: 0.1, saturation: 0.15, temperature: -0.1 },
          },
        },
      ],
    });

    const skipRes = powerWindowPresetActions.importPresetPackJson(incoming, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.added).toBe(1);
    expect(skipRes.skipped).toBe(2);
    expect(skipRes.adjusted).toBe(1);

    const overwriteRes = powerWindowPresetActions.importPresetPackJson(incoming, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(2);
    expect(overwriteRes.renamed).toBe(1);
    expect(overwriteRes.adjusted).toBe(1);
    expect(overwriteRes.message).toContain("取り込み完了:");

    const after = getPowerWindowPresetStoreState().presets;
    const studioA = after.find((p) => p.name === "スタジオ人物A");
    expect(studioA?.id).toBe(id1);
    expect(studioA?.favorite).toBe(true);
    expect(studioA?.note).toBe("上書きメモ 2行目");
    expect(studioA?.params.shape).toBe("oval");
    expect(studioA?.params.centerX).toBe(1);
    expect(studioA?.params.centerY).toBe(0);
    expect(studioA?.params.radiusX).toBe(0.05);
    expect(studioA?.params.radiusY).toBe(1);
    expect(studioA?.params.rotationDeg).toBe(180);
    expect(studioA?.params.feather).toBe(0.8);
    expect(studioA?.params.invert).toBe(false);
    expect(studioA?.params.grade.exposure).toBe(2);
    expect(after.some((p) => p.name.startsWith(`${POWER_WINDOW_PRESETS[0].label} (`))).toBe(true);

    const renameRes = powerWindowPresetActions.importPresetPackJson(incoming, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(3);
  });

  it("シナリオ 5: UI 描画で全日本語操作が揃い、内部ID非露出・10px未満・disabled:opacity・裸brightnessなし", () => {
    powerWindowPresetActions.savePreset(
      "夜景フォーカス",
      "主題強調",
      buildPowerWindowPresetConfig("product_focus"),
    );
    const html = renderToStaticMarkup(
      createElement(PowerWindowPanel, {
        config: buildPowerWindowPresetConfig("face_spotlight"),
        disabled: true,
        onChange: () => {},
        onReset: () => {},
      }),
    );

    expect(html).toContain("戻す");
    expect(html).toContain("進む");
    expect(html).toContain("コピー");
    expect(html).toContain("貼付");
    expect(html).toContain("案A控え");
    expect(html).toContain("共有");
    expect(html).toContain("自作マスク設定");
    expect(html).toContain("夜景フォーカス");
    expect(html).not.toContain("pwp_");
    expect(html).not.toMatch(/text-\[(?:[6-9](?:\.\d+)?px)\]/);
    expect(html).not.toMatch(/disabled:opacity-\d+/);
    expect(html).not.toMatch(/(?<!enabled:)hover:brightness-/);
  });
});
