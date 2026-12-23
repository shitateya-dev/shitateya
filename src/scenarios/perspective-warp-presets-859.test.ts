import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PerspectiveWarpPanel } from "../features/photo/PerspectiveWarpPanel";
import {
  applyPerspectiveWarpPreset,
  createDefaultPerspectiveWarpConfig,
  updatePerspectiveWarpCorner,
} from "../features/photo/perspectiveWarpEngine";
import {
  applyPerspectiveWarpValues,
  countPerspectiveWarpDiffs,
  detectActivePerspectiveWarpPresetId,
  extractPerspectiveWarpValues,
  isReservedPerspectiveWarpPresetName,
  listFilteredPerspectiveWarpPresets,
  PERSPECTIVE_WARP_PACK_SCHEMA,
  PERSPECTIVE_WARP_PRESETS_STORAGE_KEY,
  perspectiveWarpPresetActions,
} from "../features/photo/perspectiveWarpPresetStore";

describe("透視変形・台形補正の自作レシピ・コピー貼付・2案比較・Undo/Redo・JSON共有 (Issue #859)", () => {
  beforeEach(() => {
    perspectiveWarpPresetActions.resetForTesting();
  });

  afterEach(() => {
    perspectiveWarpPresetActions.resetForTesting();
  });

  it("シナリオ 1: 12項目自作レシピ保存・メモ・★先頭固定・検索・適用・削除・既定5種保護・破損復旧", () => {
    const base = createDefaultPerspectiveWarpConfig();
    const mockup = applyPerspectiveWarpPreset("mockup_right_angle", base);
    const customConfig = updatePerspectiveWarpCorner(
      { ...mockup, interpolation: "bilinear", showGridOverlay: false },
      0,
      { x: 0.14, y: 0.09 },
    );

    // 入力・既定5種＆reset予約名ガード
    expect(perspectiveWarpPresetActions.savePreset("   ", "", customConfig).ok).toBe(false);
    expect(isReservedPerspectiveWarpPresetName("斜めモックアップ（右傾き）")).toBe(true);
    expect(isReservedPerspectiveWarpPresetName("mockup_right_angle")).toBe(true);
    expect(isReservedPerspectiveWarpPresetName("reset")).toBe(true);
    expect(
      perspectiveWarpPresetActions.savePreset("斜めモックアップ（右傾き）", "", customConfig).ok,
    ).toBe(false);
    expect(perspectiveWarpPresetActions.savePreset("reset", "", customConfig).ok).toBe(false);

    // 2件保存
    const saved1 = perspectiveWarpPresetActions.savePreset(
      "店頭看板モックアップ",
      "駅ビル右奥パース",
      customConfig,
    );
    expect(saved1.ok).toBe(true);
    if (!saved1.ok) return;

    // 重複名拒否
    expect(
      perspectiveWarpPresetActions.savePreset(" 店頭看板モックアップ ", "", customConfig).ok,
    ).toBe(false);

    const saved2 = perspectiveWarpPresetActions.savePreset(
      "ノートPC斜め画面",
      "デスク俯瞰用",
      applyPerspectiveWarpPreset("floor_tilt", base),
    );
    expect(saved2.ok).toBe(true);
    if (!saved2.ok) return;

    // ★先頭固定・検索
    expect(perspectiveWarpPresetActions.toggleFavorite(saved1.preset.id)).toBe(true);
    const ordered = listFilteredPerspectiveWarpPresets(
      perspectiveWarpPresetActions.getState(),
      "",
      false,
    );
    expect(ordered[0].name).toBe("店頭看板モックアップ");
    expect(
      listFilteredPerspectiveWarpPresets(perspectiveWarpPresetActions.getState(), "", true),
    ).toHaveLength(1);
    expect(
      listFilteredPerspectiveWarpPresets(
        perspectiveWarpPresetActions.getState(),
        "デスク俯瞰",
        false,
      )[0].name,
    ).toBe("ノートPC斜め画面");

    // 既定5種ボタンの厳密値一致（自作カスタムは誤点灯なし、完全一致時のみ点灯）
    const appliedCustom = applyPerspectiveWarpValues(base, saved1.preset.values, {
      forceEnable: true,
    });
    expect(appliedCustom.corners[0].x).toBe(0.14);
    expect(appliedCustom.interpolation).toBe("bilinear");
    expect(appliedCustom.showGridOverlay).toBe(false);
    expect(detectActivePerspectiveWarpPresetId(appliedCustom)).toBeNull();

    const appliedFloor = applyPerspectiveWarpValues(base, saved2.preset.values, {
      forceEnable: true,
    });
    expect(detectActivePerspectiveWarpPresetId(appliedFloor)).toBe("floor_tilt");

    // 削除同時にお気に入り除去
    expect(perspectiveWarpPresetActions.deletePreset(saved1.preset.id).ok).toBe(true);
    expect(perspectiveWarpPresetActions.getState().favoriteIds).toEqual([]);

    // 破損 localStorage 復旧 & 孤立お気に入り ID 除去
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(PERSPECTIVE_WARP_PRESETS_STORAGE_KEY, "{broken-json");
      perspectiveWarpPresetActions.reloadFromStorageForTesting();
      expect(perspectiveWarpPresetActions.getState().presets).toEqual([]);

      localStorage.setItem(
        PERSPECTIVE_WARP_PRESETS_STORAGE_KEY,
        JSON.stringify({
          presets: [
            {
              id: "pwp-ok",
              name: "復旧モックアップ",
              note: "",
              createdAt: 100,
              values: extractPerspectiveWarpValues(mockup),
            },
          ],
          favoriteIds: ["pwp-orphan", "pwp-ok"],
        }),
      );
      perspectiveWarpPresetActions.reloadFromStorageForTesting();
      expect(perspectiveWarpPresetActions.getState().favoriteIds).toEqual(["pwp-ok"]);
    }
  });

  it("シナリオ 2: ディープコピー貼付・2案差分計上・bypassed 独立共存", () => {
    const base = createDefaultPerspectiveWarpConfig();
    const slotA = extractPerspectiveWarpValues(
      applyPerspectiveWarpPreset("vertical_keystone_fix", base),
    );
    const slotB = extractPerspectiveWarpValues({
      ...applyPerspectiveWarpPreset("vertical_keystone_fix", base),
      verticalKeystone: 12,
      interpolation: "bilinear",
      showGridOverlay: false,
    });

    expect(countPerspectiveWarpDiffs(slotA, slotA)).toBe(0);
    expect(countPerspectiveWarpDiffs(slotA, slotB)).toBe(3);

    const srcConfig = applyPerspectiveWarpPreset("mockup_left_angle", base);
    const copied = perspectiveWarpPresetActions.copyToClipboard(srcConfig);
    expect(copied.ok).toBe(true);
    const clip = perspectiveWarpPresetActions.getClipboard();
    expect(clip?.values.corners[0].y).toBe(0.17);

    // bypassed: true（元画像比較中）を保ったまま案Bへ切替
    const bypassedBase = { ...applyPerspectiveWarpPreset("floor_tilt", base), bypassed: true };
    const switched = applyPerspectiveWarpValues(bypassedBase, slotB, {
      preserveBypassed: true,
    });
    expect(switched.bypassed).toBe(true);
    expect(switched.verticalKeystone).toBe(12);
    expect(switched.interpolation).toBe("bilinear");
    expect(detectActivePerspectiveWarpPresetId(switched)).toBeNull();
  });

  it("シナリオ 3: JSON 共有書き出し（ID 非露出）・重複 3 方針・範囲/列挙補正・破損防御", () => {
    // 0件書き出しガード
    expect(perspectiveWarpPresetActions.exportJson().ok).toBe(false);

    const base = createDefaultPerspectiveWarpConfig();
    const saved = perspectiveWarpPresetActions.savePreset(
      "店頭看板モックアップ",
      "共有元",
      applyPerspectiveWarpPreset("mockup_right_angle", base),
    );
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    perspectiveWarpPresetActions.toggleFavorite(saved.preset.id);

    const exported = perspectiveWarpPresetActions.exportJson();
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain('"presetId"');
    expect(exported.json).not.toContain("pwp-");

    // 破損 JSON・不正スキーマ防御
    expect(perspectiveWarpPresetActions.importJson("{not json", "skip").ok).toBe(false);
    expect(
      perspectiveWarpPresetActions.importJson(
        JSON.stringify({ schema: "other.schema", presets: [] }),
        "skip",
      ).ok,
    ).toBe(false);

    const baseValues = extractPerspectiveWarpValues(base);

    // 1) skip: 重複スキップは補正カウントを汚さず、予約名は無効
    const skipRes = perspectiveWarpPresetActions.importJson(
      JSON.stringify({
        schema: PERSPECTIVE_WARP_PACK_SCHEMA,
        version: 1,
        presets: [
          {
            name: "店頭看板モックアップ",
            note: "スキップ予定",
            values: { ...baseValues, verticalKeystone: 999 },
          },
          {
            name: "建築あおり補正（縦）",
            note: "予約名拒否",
            values: baseValues,
          },
          {
            name: "制御\u0000文字\nレシピ",
            note: "正常\u0007メモ",
            values: {
              corners: [
                { x: -2.0, y: 0 },
                { x: 3.0, y: 0 },
                { x: 1, y: 1 },
                { x: 0, y: 1 },
              ],
              verticalKeystone: 120,
              horizontalKeystone: -90,
              interpolation: "nearest",
              showGridOverlay: "yes",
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
    expect(skipRes.clamped).toBe(6); // x0, x1, vKeystone, hKeystone, interpolation, showGridOverlay
    expect(skipRes.message).toContain("取り込み完了:");

    const imported = perspectiveWarpPresetActions
      .getState()
      .presets.find((p) => p.name.includes("制御"));
    expect(imported?.values.corners[0].x).toBe(-0.5);
    expect(imported?.values.corners[1].x).toBe(1.5);
    expect(imported?.values.verticalKeystone).toBe(50);
    expect(imported?.values.horizontalKeystone).toBe(-50);
    expect(imported?.values.interpolation).toBe("bicubic");
    expect(imported?.values.showGridOverlay).toBe(true);

    // 2) overwrite: 既存 ID・お気に入り維持
    const overwriteRes = perspectiveWarpPresetActions.importJson(
      JSON.stringify({
        schema: PERSPECTIVE_WARP_PACK_SCHEMA,
        version: 1,
        presets: [
          {
            name: "店頭看板モックアップ",
            note: "更新メモ",
            favorite: false,
            values: { ...baseValues, verticalKeystone: -20 },
          },
        ],
      }),
      "overwrite",
    );
    expect(overwriteRes.overwritten).toBe(1);
    const afterOverwrite = perspectiveWarpPresetActions.getState();
    const kept = afterOverwrite.presets.find((p) => p.name === "店頭看板モックアップ");
    expect(kept?.id).toBe(saved.preset.id);
    expect(afterOverwrite.favoriteIds).toContain(saved.preset.id);
    expect(kept?.note).toBe("更新メモ");

    // 3) rename: 重複時に別名追加
    const renameRes = perspectiveWarpPresetActions.importJson(
      JSON.stringify({
        schema: PERSPECTIVE_WARP_PACK_SCHEMA,
        version: 1,
        presets: [{ name: "店頭看板モックアップ", note: "別名版", values: baseValues }],
      }),
      "rename",
    );
    expect(renameRes.added).toBe(1);
    expect(
      perspectiveWarpPresetActions
        .getState()
        .presets.some((p) => p.name === "店頭看板モックアップ (2)"),
    ).toBe(true);
  });

  it("シナリオ 4: トークン規約（10px以上・disabled:opacity-100・固定色/裸hoverゼロ・単一重複ラベル）と描画検証", () => {
    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/features/photo/PerspectiveWarpPanel.tsx"),
      "utf8",
    );
    const storeSrc = readFileSync(
      resolve(process.cwd(), "src/features/photo/perspectiveWarpPresetStore.ts"),
      "utf8",
    );

    expect(panelSrc.match(/text-\[[0-9](?:\.[0-9]+)?px\]/g) ?? []).toEqual([]);
    expect(panelSrc.match(/disabled:opacity-(?!100\b)\S+/g) ?? []).toEqual([]);
    expect(panelSrc.match(/hover:brightness-/g) ?? []).toEqual([]);
    expect(panelSrc.match(/(?:bg|text|border)-\[#[0-9a-fA-F]{3,8}\]/g) ?? []).toEqual([]);
    expect(panelSrc.split("重複時の扱い").length - 1).toBe(1);
    expect(storeSrc.match(/#[0-9a-fA-F]{3,8}/g) ?? []).toEqual([]);

    const base = createDefaultPerspectiveWarpConfig();
    perspectiveWarpPresetActions.savePreset(
      "店頭看板モックアップ",
      "テスト用メモ",
      applyPerspectiveWarpPreset("mockup_right_angle", base),
    );

    const html = renderToStaticMarkup(
      createElement(PerspectiveWarpPanel, {
        config: applyPerspectiveWarpPreset("vertical_keystone_fix", base),
        layerName: "看板レイヤー",
        editActive: false,
        onChange: () => undefined,
        onToggleEditActive: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="perspective-warp-ops-bar"');
    expect(html).toContain('data-testid="perspective-warp-custom-section"');
    expect(html).toContain("店頭看板モックアップ");
    expect(html).toContain("テスト用メモ");
    expect(html).toContain("建築あおり補正（縦）");
    expect(html).not.toContain("pwp-");
  });
});
