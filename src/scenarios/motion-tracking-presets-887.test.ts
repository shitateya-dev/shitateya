import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { MotionTrackingPanel } from "../features/tracking/MotionTrackingPanel";
import {
  createDefaultFollowAttachment,
  createDefaultStabilizationConfig,
} from "../features/tracking/motionTrackingMath";
import {
  applySettingsToAttachment,
  applySettingsToStabilization,
  BUILT_IN_MOTION_TRACKING_RECIPES,
  clearMotionTrackingClipboard,
  copyMotionTrackingSettings,
  countMotionTrackingDiffs,
  DEFAULT_MOTION_TRACKING_RECIPE_SETTINGS,
  deleteCustomMotionTrackingRecipe,
  detectActiveMotionTrackingRecipeName,
  exportMotionTrackingPresetPack,
  filterMotionTrackingRecipes,
  getAllMotionTrackingRecipes,
  importMotionTrackingPresetPack,
  isReservedMotionTrackingRecipeName,
  loadCustomMotionTrackingRecipes,
  MOTION_TRACKING_CORE_FIELD_COUNT,
  MOTION_TRACKING_HISTORY_LIMIT,
  MOTION_TRACKING_PACK_SCHEMA,
  MOTION_TRACKING_PACK_VERSION,
  MOTION_TRACKING_RECIPE_STORAGE_KEY,
  readMotionTrackingClipboard,
  toggleFavoriteMotionTrackingRecipe,
  upsertCustomMotionTrackingRecipe,
} from "../features/tracking/motionTrackingPresetStore";

afterEach(() => {
  clearMotionTrackingClipboard();
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(MOTION_TRACKING_RECIPE_STORAGE_KEY);
  }
});

describe("被写体追従・手ブレ補正の自作レシピ・比較・共有と操作状態統一 (Issue #887)", () => {
  it("シナリオ 1: 自作レシピ保存・既定 3 種保護・★先頭固定・検索・適用時のバイパス/参照先維持・破損復旧", () => {
    expect(MOTION_TRACKING_CORE_FIELD_COUNT).toBe(18);
    expect(BUILT_IN_MOTION_TRACKING_RECIPES).toHaveLength(3);
    expect(MOTION_TRACKING_HISTORY_LIMIT).toBe(50);

    // 既定レシピ名の保護
    for (const bi of BUILT_IN_MOTION_TRACKING_RECIPES) {
      expect(isReservedMotionTrackingRecipeName(bi.name)).toBe(true);
      const blocked = upsertCustomMotionTrackingRecipe([], {
        name: bi.name,
        note: "上書き試行",
        settings: DEFAULT_MOTION_TRACKING_RECIPE_SETTINGS,
      });
      expect(blocked.ok).toBe(false);
      const del = deleteCustomMotionTrackingRecipe([], bi.name);
      expect(del.deleted).toBe(false);
    }

    // 保存・更新・お気に入り先頭固定・検索
    const customSettings = {
      tracking: {
        region: { x: 120, y: 80, width: 48, height: 48 },
        searchRadius: 32,
        matchMetric: "ncc" as const,
        subpixelRefinement: false,
        targetKind: "caption" as const,
        offsetX: 12,
        offsetY: -44,
        mosaicBlockPx: 20,
        scaleMultiplier: 1.5,
      },
      stabilization: {
        mode: "camera_lock" as const,
        strength: 88,
        maxZoom: 1.45,
        autoCrop: false,
        cameraLock: true,
        smoothingKernel: "moving_average" as const,
      },
    };
    const s1 = upsertCustomMotionTrackingRecipe([], {
      name: "ジンバル補助",
      note: "夜の屋外撮影向け",
      settings: customSettings,
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;

    const s2 = upsertCustomMotionTrackingRecipe(s1.recipes, {
      name: "人物フォロー",
      note: "インタビュー室内",
      settings: DEFAULT_MOTION_TRACKING_RECIPE_SETTINGS,
    });
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;

    const favList = toggleFavoriteMotionTrackingRecipe(s2.recipes, "人物フォロー");
    const ordered = getAllMotionTrackingRecipes(favList);
    expect(ordered[0]?.name).toBe("人物フォロー");
    expect(ordered[0]?.favorite).toBe(true);
    expect(filterMotionTrackingRecipes(ordered, "屋外").map((r) => r.name)).toEqual([
      "ジンバル補助",
    ]);
    expect(detectActiveMotionTrackingRecipeName(ordered, customSettings)).toBe("ジンバル補助");

    // 適用時に stabilization.enabled と attachment.targetClipId を維持する
    const currentStab = { ...createDefaultStabilizationConfig(), enabled: false };
    const appliedStab = applySettingsToStabilization(customSettings, currentStab);
    expect(appliedStab.enabled).toBe(false);
    expect(appliedStab.strength).toBe(88);
    expect(appliedStab.mode).toBe("camera_lock");

    const currentAttach = {
      ...createDefaultFollowAttachment("mosaic_blur"),
      targetClipId: "clip_overlay_keep_99",
    };
    const appliedAttach = applySettingsToAttachment(customSettings, currentAttach);
    expect(appliedAttach.targetClipId).toBe("clip_overlay_keep_99");
    expect(appliedAttach.targetKind).toBe("caption");
    expect(appliedAttach.offsetY).toBe(-44);

    // 破損 localStorage からの安全復旧
    if (typeof window !== "undefined") {
      window.localStorage.setItem(MOTION_TRACKING_RECIPE_STORAGE_KEY, "{corrupt_json");
      expect(loadCustomMotionTrackingRecipes()).toEqual([]);
    }
  });

  it("シナリオ 2: クリップ横断ディープコピー貼付と 18 項目 A/B 差分比較", () => {
    const src = {
      tracking: {
        region: { x: 10, y: 20, width: 30, height: 40 },
        searchRadius: 28,
        matchMetric: "sad" as const,
        subpixelRefinement: true,
        targetKind: "sticker_image" as const,
        offsetX: -15,
        offsetY: 25,
        mosaicBlockPx: 14,
        scaleMultiplier: 1.3,
      },
      stabilization: {
        mode: "translation" as const,
        strength: 50,
        maxZoom: 1.15,
        autoCrop: true,
        cameraLock: false,
        smoothingKernel: "moving_average" as const,
      },
    };
    copyMotionTrackingSettings(src);
    // 元オブジェクトの破壊的変更が控えに影響しないこと
    src.tracking.region.x = 999;
    src.stabilization.strength = 1;

    const pasted = readMotionTrackingClipboard();
    expect(pasted).not.toBeNull();
    expect(pasted?.tracking.region.x).toBe(10);
    expect(pasted?.stabilization.strength).toBe(50);

    // 18 項目完全差分チェック（全項目が異なるケースで 18）
    const diffAll = countMotionTrackingDiffs(
      {
        tracking: {
          region: { x: 0, y: 0, width: 10, height: 10 },
          searchRadius: 10,
          matchMetric: "hybrid",
          subpixelRefinement: true,
          targetKind: "caption",
          offsetX: 0,
          offsetY: 0,
          mosaicBlockPx: 8,
          scaleMultiplier: 1,
        },
        stabilization: {
          mode: "perspective",
          strength: 20,
          maxZoom: 1.1,
          autoCrop: true,
          cameraLock: false,
          smoothingKernel: "gaussian",
        },
      },
      {
        tracking: {
          region: { x: 50, y: 60, width: 40, height: 50 },
          searchRadius: 40,
          matchMetric: "ncc",
          subpixelRefinement: false,
          targetKind: "mosaic_blur",
          offsetX: 15,
          offsetY: -20,
          mosaicBlockPx: 24,
          scaleMultiplier: 2,
        },
        stabilization: {
          mode: "camera_lock",
          strength: 95,
          maxZoom: 1.8,
          autoCrop: false,
          cameraLock: true,
          smoothingKernel: "moving_average",
        },
      },
    );
    expect(diffAll).toBe(18);
  });

  it("シナリオ 3: JSON 設定パック書出（0 件抑止・内部 ID 非露出）と読込（重複 3 方針・サニタイズ・破損防御）", () => {
    // 0 件ガード
    const emptyExport = exportMotionTrackingPresetPack([]);
    expect(emptyExport.ok).toBe(false);

    const saved = upsertCustomMotionTrackingRecipe([], {
      name: "街歩きテスト",
      note: "共有用メモ",
      favorite: true,
      settings: DEFAULT_MOTION_TRACKING_RECIPE_SETTINGS,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const exp = exportMotionTrackingPresetPack(saved.recipes);
    expect(exp.ok).toBe(true);
    if (!exp.ok) return;
    expect(exp.json).toContain(MOTION_TRACKING_PACK_SCHEMA);
    expect(exp.json).toContain(`"version": ${MOTION_TRACKING_PACK_VERSION}`);
    // 内部 ID 非露出
    expect(/"targetClipId"|"clipId"|"id"|ov_/.test(exp.json)).toBe(false);

    // 破損・不正スキーマ・空入力防御
    expect(importMotionTrackingPresetPack("", saved.recipes, "skip").ok).toBe(false);
    expect(importMotionTrackingPresetPack("{broken", saved.recipes, "skip").ok).toBe(false);
    expect(
      importMotionTrackingPresetPack(
        JSON.stringify({ schema: "other", version: 1, presets: [] }),
        saved.recipes,
        "skip",
      ).ok,
    ).toBe(false);

    // 重複 3 方針＋既定保護＋範囲外/非有限/列挙/制御文字サニタイズ
    const dirtyPack = JSON.stringify({
      schema: MOTION_TRACKING_PACK_SCHEMA,
      version: MOTION_TRACKING_PACK_VERSION,
      presets: [
        {
          name: "街歩きテスト",
          note: "更新メモ",
          settings: {
            tracking: {
              region: { x: -5, y: 10, width: 1, height: 10000 },
              searchRadius: 999,
              matchMetric: "unknown_metric",
              subpixelRefinement: "yes",
              targetKind: "invalid_kind",
              offsetX: 900,
              offsetY: -900,
              mosaicBlockPx: 1,
              scaleMultiplier: 9.9,
            },
            stabilization: {
              mode: "weird_mode",
              strength: 150,
              maxZoom: 0.2,
              autoCrop: 1,
              cameraLock: "no",
              smoothingKernel: "magic",
            },
          },
        },
        {
          name: "歩き撮り標準",
          note: "既定名衝突",
          settings: DEFAULT_MOTION_TRACKING_RECIPE_SETTINGS,
        },
        {
          name: "制御\u0007文字\n名",
          note: "メモ\u0000入り",
          settings: DEFAULT_MOTION_TRACKING_RECIPE_SETTINGS,
        },
        {
          name: "   ",
          note: "空名無効",
          settings: DEFAULT_MOTION_TRACKING_RECIPE_SETTINGS,
        },
      ],
    });

    const skipRes = importMotionTrackingPresetPack(dirtyPack, saved.recipes, "skip");
    expect(skipRes.ok).toBe(true);
    if (skipRes.ok) {
      expect(skipRes.summary.skipped).toBe(2); // 街歩きテスト + 既定保護
      expect(skipRes.summary.protectedBuiltIn).toBe(1);
      expect(skipRes.summary.invalid).toBe(1);
      expect(skipRes.summary.normalized).toBeGreaterThan(0);
      expect(skipRes.recipes.find((r) => r.name === "街歩きテスト")?.note).toBe("共有用メモ");
      expect(skipRes.recipes.find((r) => r.name === "制御文字名")?.note).toBe("メモ入り");
    }

    const overwriteRes = importMotionTrackingPresetPack(dirtyPack, saved.recipes, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    if (overwriteRes.ok) {
      expect(overwriteRes.summary.overwritten).toBe(1);
      expect(overwriteRes.summary.protectedBuiltIn).toBe(1);
      const updated = overwriteRes.recipes.find((r) => r.name === "街歩きテスト");
      expect(updated?.note).toBe("更新メモ");
      expect(updated?.settings.tracking.region.x).toBe(0);
      expect(updated?.settings.tracking.region.width).toBe(4);
      expect(updated?.settings.tracking.searchRadius).toBe(64);
      expect(updated?.settings.tracking.matchMetric).toBe("hybrid");
      expect(updated?.settings.tracking.offsetX).toBe(300);
      expect(updated?.settings.tracking.offsetY).toBe(-300);
      expect(updated?.settings.tracking.mosaicBlockPx).toBe(4);
      expect(updated?.settings.tracking.scaleMultiplier).toBe(2.5);
      expect(updated?.settings.stabilization.mode).toBe("perspective");
      expect(updated?.settings.stabilization.strength).toBe(100);
      expect(updated?.settings.stabilization.maxZoom).toBe(1);
    }

    const renameRes = importMotionTrackingPresetPack(dirtyPack, saved.recipes, "rename");
    expect(renameRes.ok).toBe(true);
    if (renameRes.ok) {
      expect(renameRes.summary.renamed).toBe(2); // 街歩きテスト (2) + 歩き撮り標準 (2)
      expect(renameRes.recipes.some((r) => r.name === "街歩きテスト (2)")).toBe(true);
      expect(renameRes.recipes.some((r) => r.name === "歩き撮り標準 (2)")).toBe(true);
    }
  });

  it("シナリオ 4: 裸ホバー・直書き rgba 解消、単一ラベル・極小文字/減衰ゼロ・運用バー描画", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const panelSrc = fs.readFileSync(
      path.join(repoRoot, "src/features/tracking/MotionTrackingPanel.tsx"),
      "utf8",
    );

    // 裸 hover:brightness-* と disabled:hover:brightness-* がゼロ（enabled:hover:brightness-* のみ許可）
    const bareHoverMatches = panelSrc.match(/(?<!enabled:)hover:brightness-[^\s"'`]+/g) ?? [];
    expect(bareHoverMatches).toEqual([]);
    expect(panelSrc).not.toContain("disabled:hover:brightness-");
    expect(panelSrc).not.toMatch(/rgba\(/);
    expect(panelSrc).not.toMatch(/text-\[(?:[6-9](?:\.\d+)?px)\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    // 単一の「重複時の扱い」ラベル
    const dupLabelMatches = panelSrc.match(/重複時の扱い/g) ?? [];
    expect(dupLabelMatches).toHaveLength(1);

    // SSR 初期描画に運用バー・A/B 差分バッジ・定番レシピ/JSON 共有トグルが含まれる
    const html = renderToStaticMarkup(createElement(MotionTrackingPanel, { tab: "tracking" }));
    expect(html).toContain('data-testid="tracking-ops-bar"');
    expect(html).toContain('data-testid="tracking-ab-diff-badge"');
    expect(html).toContain("差分 0項目");
    expect(html).toContain('data-testid="tracking-recipes-toggle"');
    expect(html).toContain('data-testid="tracking-share-toggle"');
  });
});
