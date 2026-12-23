import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GroundReflectionPanel } from "../features/photo/GroundReflectionPanel";
import {
  applyGroundReflectionPreset,
  createDefaultGroundReflectionConfig,
  DEFAULT_GROUND_SHADOW_COLOR_HEX,
  updateGroundReflectionParams,
} from "../features/photo/groundReflectionEngine";
import {
  applyGroundReflectionValues,
  countGroundReflectionDiffs,
  detectActiveGroundReflectionPresetId,
  extractGroundReflectionValues,
  GROUND_REFLECTION_PACK_SCHEMA,
  GROUND_REFLECTION_PRESETS_STORAGE_KEY,
  groundReflectionPresetActions,
  isReservedGroundReflectionPresetName,
  listFilteredGroundReflectionPresets,
} from "../features/photo/groundReflectionPresetStore";

describe("接地影・床面リフレクションの自作スタジオレシピ・コピー貼付・2案比較・Undo/Redo・JSON共有 (Issue #849)", () => {
  beforeEach(() => {
    groundReflectionPresetActions.resetForTesting();
  });

  afterEach(() => {
    groundReflectionPresetActions.resetForTesting();
  });

  it("シナリオ 1: 14項目自作レシピ保存・メモ・★先頭固定・検索・適用・削除・既定5種保護・破損復旧", () => {
    const glossy = applyGroundReflectionPreset("glossy_table");
    const customConfig = updateGroundReflectionParams(glossy, {
      shadowOpacity: 0.72,
      shadowColorHex: "#1a2030",
      reflectionOpacity: 0.64,
    });

    // 入力・既定5種予約名ガード
    expect(groundReflectionPresetActions.savePreset("   ", "", customConfig).ok).toBe(false);
    expect(isReservedGroundReflectionPresetName("スタジオ商品撮影")).toBe(true);
    expect(isReservedGroundReflectionPresetName("glossy_table")).toBe(true);
    expect(groundReflectionPresetActions.savePreset("スタジオ商品撮影", "", customConfig).ok).toBe(
      false,
    );
    expect(groundReflectionPresetActions.savePreset("glossy_table", "", customConfig).ok).toBe(
      false,
    );

    // 2件保存
    const saved1 = groundReflectionPresetActions.savePreset(
      "白背景EC定番",
      "コスメボトル撮影用",
      customConfig,
    );
    expect(saved1.ok).toBe(true);
    if (!saved1.ok) return;

    // 重複名拒否
    expect(groundReflectionPresetActions.savePreset(" 白背景EC定番 ", "", customConfig).ok).toBe(
      false,
    );

    const saved2 = groundReflectionPresetActions.savePreset(
      "ダーク床強調",
      "ガジェット広告向け",
      applyGroundReflectionPreset("neon_floor_glow"),
    );
    expect(saved2.ok).toBe(true);
    if (!saved2.ok) return;

    // お気に入り先頭固定 & 検索絞り込み
    expect(groundReflectionPresetActions.toggleFavorite(saved1.preset.id)).toBe(true);
    const ordered = listFilteredGroundReflectionPresets(
      groundReflectionPresetActions.getState(),
      "",
      false,
    );
    expect(ordered[0].name).toBe("白背景EC定番");
    expect(
      listFilteredGroundReflectionPresets(groundReflectionPresetActions.getState(), "", true),
    ).toHaveLength(1);
    expect(
      listFilteredGroundReflectionPresets(
        groundReflectionPresetActions.getState(),
        "ガジェット",
        false,
      )[0].name,
    ).toBe("ダーク床強調");

    // 自作レシピ適用時は既定5種ボタンが誤点灯せず、一致時のみ点灯
    const appliedCustom = applyGroundReflectionValues(
      createDefaultGroundReflectionConfig(),
      saved1.preset.values,
      { forceEnable: true },
    );
    expect(appliedCustom.enabled).toBe(true);
    expect(appliedCustom.shadowOpacity).toBe(0.72);
    expect(appliedCustom.shadowColorHex).toBe("#1a2030");
    expect(detectActiveGroundReflectionPresetId(appliedCustom)).toBeNull();

    const appliedBuiltInMatch = applyGroundReflectionValues(
      createDefaultGroundReflectionConfig(),
      saved2.preset.values,
      { forceEnable: true },
    );
    expect(detectActiveGroundReflectionPresetId(appliedBuiltInMatch)).toBe("neon_floor_glow");

    // 削除同時にお気に入り除去
    expect(groundReflectionPresetActions.deletePreset(saved1.preset.id).ok).toBe(true);
    expect(groundReflectionPresetActions.getState().favoriteIds).toEqual([]);

    // 破損 localStorage 復旧 & 孤立お気に入り ID 除去
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(GROUND_REFLECTION_PRESETS_STORAGE_KEY, "{broken-json");
      groundReflectionPresetActions.reloadFromStorageForTesting();
      expect(groundReflectionPresetActions.getState().presets).toEqual([]);

      localStorage.setItem(
        GROUND_REFLECTION_PRESETS_STORAGE_KEY,
        JSON.stringify({
          presets: [
            {
              id: "grp-valid",
              name: "復旧レシピ",
              note: "",
              createdAt: 100,
              values: extractGroundReflectionValues(applyGroundReflectionPreset("studio_product")),
            },
          ],
          favoriteIds: ["grp-orphan", "grp-valid"],
        }),
      );
      groundReflectionPresetActions.reloadFromStorageForTesting();
      expect(groundReflectionPresetActions.getState().favoriteIds).toEqual(["grp-valid"]);
    }
  });

  it("シナリオ 2: ディープコピー貼付・2案差分計上・bypassed 独立共存", () => {
    const slotA = extractGroundReflectionValues(applyGroundReflectionPreset("studio_product"));
    const slotB = extractGroundReflectionValues(
      updateGroundReflectionParams(applyGroundReflectionPreset("studio_product"), {
        shadowOpacity: 0.85,
        shadowBlurPx: 20,
        reflectionEnabled: false,
      }),
    );

    expect(countGroundReflectionDiffs(slotA, slotA)).toBe(0);
    expect(countGroundReflectionDiffs(slotA, slotB)).toBe(3);

    const copied = groundReflectionPresetActions.copyToClipboard(
      applyGroundReflectionPreset("glossy_table"),
    );
    expect(copied.ok).toBe(true);
    const clip = groundReflectionPresetActions.getClipboard();
    expect(clip).not.toBeNull();
    expect(clip?.values.reflectionOpacity).toBe(0.68);

    // bypassed: true（元画像比較中）を保ったまま別案切替できること
    const bypassedBase = {
      ...applyGroundReflectionPreset("studio_product"),
      bypassed: true,
    };
    const switched = applyGroundReflectionValues(bypassedBase, slotB, {
      preserveBypassed: true,
    });
    expect(switched.bypassed).toBe(true);
    expect(switched.shadowOpacity).toBe(0.85);
    expect(switched.reflectionEnabled).toBe(false);
    expect(detectActiveGroundReflectionPresetId(switched)).toBeNull();
  });

  it("シナリオ 3: JSON 共有書き出し（ID 非露出）・重複 3 方針・範囲/HEX 色補正・破損防御", () => {
    // 0件書き出しガード
    expect(groundReflectionPresetActions.exportJson().ok).toBe(false);

    const saved = groundReflectionPresetActions.savePreset(
      "白背景EC定番",
      "共有元メモ",
      applyGroundReflectionPreset("studio_product"),
    );
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    groundReflectionPresetActions.toggleFavorite(saved.preset.id);

    const exported = groundReflectionPresetActions.exportJson();
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain('"presetId"');
    expect(exported.json).not.toContain("grp-");

    // 破損 JSON / 不正スキーマ防御
    expect(groundReflectionPresetActions.importJson("{bad", "skip").ok).toBe(false);
    expect(
      groundReflectionPresetActions.importJson(
        JSON.stringify({ schema: "unknown.schema", presets: [] }),
        "skip",
      ).ok,
    ).toBe(false);

    // 1) skip: 重複はスキップし補正件数を汚さない。既定5種予約名は無効。
    const baseValues = extractGroundReflectionValues(applyGroundReflectionPreset("studio_product"));
    const skipRes = groundReflectionPresetActions.importJson(
      JSON.stringify({
        schema: GROUND_REFLECTION_PACK_SCHEMA,
        version: 1,
        presets: [
          {
            name: "白背景EC定番",
            note: "スキップ予定",
            values: { ...baseValues, shadowOpacity: 99, shadowColorHex: "invalid" },
          },
          {
            name: "スタジオ商品撮影",
            note: "予約名で拒否",
            values: baseValues,
          },
          {
            name: "制御\u0000文字\nレシピ",
            note: "正常\u0007メモ",
            values: {
              ...baseValues,
              shadowOpacity: 2.5,
              shadowColorHex: "#abc",
              groundOffsetPx: -999,
            },
          },
        ],
      }),
      "skip",
    );
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skipped).toBe(1);
    expect(skipRes.invalid).toBe(1);
    expect(skipRes.added).toBe(1);
    expect(skipRes.clamped).toBe(3); // shadowOpacity, #abc->#aabbcc, groundOffsetPx
    expect(skipRes.message).toContain("取り込み完了:");

    const imported = groundReflectionPresetActions
      .getState()
      .presets.find((p) => p.name.includes("制御"));
    expect(imported?.values.shadowOpacity).toBe(1);
    expect(imported?.values.shadowColorHex).toBe("#aabbcc");
    expect(imported?.values.groundOffsetPx).toBe(-40);

    // 2) overwrite: 既存 ID とお気に入り状態を維持し、不正色を既定色へ補正
    const overwriteRes = groundReflectionPresetActions.importJson(
      JSON.stringify({
        schema: GROUND_REFLECTION_PACK_SCHEMA,
        version: 1,
        presets: [
          {
            name: "白背景EC定番",
            note: "更新メモ",
            favorite: false,
            values: {
              ...baseValues,
              shadowColorHex: "not-hex",
              reflectionFadeCurve: Number.NaN,
            },
          },
        ],
      }),
      "overwrite",
    );
    expect(overwriteRes.overwritten).toBe(1);
    const stateAfter = groundReflectionPresetActions.getState();
    const kept = stateAfter.presets.find((p) => p.name === "白背景EC定番");
    expect(kept?.id).toBe(saved.preset.id);
    expect(stateAfter.favoriteIds).toContain(saved.preset.id);
    expect(kept?.note).toBe("更新メモ");
    expect(kept?.values.shadowColorHex).toBe(DEFAULT_GROUND_SHADOW_COLOR_HEX);

    // 3) rename: 重複時に別名追加
    const renameRes = groundReflectionPresetActions.importJson(
      JSON.stringify({
        schema: GROUND_REFLECTION_PACK_SCHEMA,
        version: 1,
        presets: [{ name: "白背景EC定番", note: "別名版", values: baseValues }],
      }),
      "rename",
    );
    expect(renameRes.added).toBe(1);
    expect(
      groundReflectionPresetActions.getState().presets.some((p) => p.name === "白背景EC定番 (2)"),
    ).toBe(true);
  });

  it("シナリオ 4: トークン規約（10px以上・disabled:opacity-100・固定色/透過ラッパーゼロ・単一重複ラベル）と描画検証", () => {
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/photo/GroundReflectionPanel.tsx"),
      "utf8",
    );
    const storeSrc = readFileSync(
      resolve(process.cwd(), "src/features/photo/groundReflectionPresetStore.ts"),
      "utf8",
    );

    expect(panelSrc.match(/text-\[[0-9](?:\.[0-9]+)?px\]/g) ?? []).toEqual([]);
    expect(panelSrc.match(/disabled:opacity-(?!100\b)\S+/g) ?? []).toEqual([]);
    expect(panelSrc.match(/hover:brightness-/g) ?? []).toEqual([]);
    expect(panelSrc.match(/(?:bg|text|border)-\[#[0-9a-fA-F]{3,8}\]/g) ?? []).toEqual([]);
    expect(panelSrc.split("重複時の扱い").length - 1).toBe(1);
    expect(storeSrc.match(/#[0-9a-fA-F]{3,8}/g) ?? []).toEqual([]);

    groundReflectionPresetActions.savePreset(
      "白背景EC定番",
      "テスト用メモ",
      applyGroundReflectionPreset("studio_product"),
    );

    const html = renderToStaticMarkup(
      createElement(GroundReflectionPanel, {
        config: applyGroundReflectionPreset("glossy_table"),
        layerName: "商品ボトル",
        onChange: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="ground-reflection-ops-bar"');
    expect(html).toContain('data-testid="ground-reflection-custom-section"');
    expect(html).toContain("白背景EC定番");
    expect(html).toContain("テスト用メモ");
    expect(html).toContain("艶ありテーブル反射");
    expect(html).not.toContain("grp-");
  });
});
