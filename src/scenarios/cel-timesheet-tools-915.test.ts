import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { CelTimesheetStudioModal } from "../features/cel_timesheet/CelTimesheetStudioModal";
import {
  BUILT_IN_CEL_RECIPES,
  CEL_PACK_SCHEMA,
  CEL_PACK_VERSION,
  CEL_RECIPE_STORAGE_KEY,
  CSV_UTF8_BOM,
  celRecipeToXdtsText,
  deleteCustomCelRecipe,
  escapeCsvCell,
  exportCelSheetCsv,
  exportCelSheetJson,
  exportCelSheetMarkdown,
  extractCelRecipeLayers,
  filterCelRecipes,
  filterCelSheetLayers,
  getAllCelRecipes,
  importCelSheetPack,
  isReservedCelRecipeName,
  loadCustomCelRecipes,
  toggleFavoriteCelRecipe,
  upsertCustomCelRecipe,
} from "../features/cel_timesheet/celTimesheetExport";
import {
  celTimesheetActions,
  createDefaultCelTimesheetState,
  getCelTimesheetState,
} from "../features/cel_timesheet/celTimesheetStore";

afterEach(() => {
  celTimesheetActions.resetForTest();
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(CEL_RECIPE_STORAGE_KEY);
  }
});

describe("セル・タイムシートの検索・定番レシピ・3 形式進行表共有と無効表示統一 (Issue #915)", () => {
  it("シナリオ 1: 無効透過 disabled:opacity-45・hover:opacity-90・極小文字・裸ホバーがゼロ", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const src = fs.readFileSync(
      path.join(repoRoot, "src/features/cel_timesheet/CelTimesheetStudioModal.tsx"),
      "utf8",
    );

    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src).not.toContain("hover:opacity-90");
    expect(src.match(/(?<!enabled:)hover:brightness-[^\s"'`]+/g) ?? []).toEqual([]);
    expect(src).not.toMatch(/text-\[(?:[6-9](?:\.\d+)?px)\]/);
    expect(src.match(/重複時の扱い/g) ?? []).toHaveLength(1);

    const html = renderToStaticMarkup(
      createElement(CelTimesheetStudioModal, { open: true, onClose: () => {} }),
    );
    expect(html).toContain('data-testid="cel-undo-btn"');
    expect(html).toContain('data-testid="cel-redo-btn"');
    expect(html).toContain("disabled:text-[var(--select-fg-disabled)]");
    expect(html).toContain("disabled:opacity-100");
    expect(html).toContain('data-testid="cel-filter-bar"');
    expect(html).toContain('data-testid="cel-tools-bar"');
    expect(html).toContain('data-testid="cel-recipes-toggle"');
    expect(html).toContain('data-testid="cel-share-toggle"');
  });

  it("シナリオ 2: 列名・絵名・コマ番号＋状態（すべて/作画区間/止め/空セル）絞り込み", () => {
    const sheet = createDefaultCelTimesheetState();
    const all = filterCelSheetLayers(sheet.layers, "", "all");
    expect(all.totalCount).toBeGreaterThan(0);
    expect(all.matchedCount).toBe(all.totalCount);

    const holds = filterCelSheetLayers(sheet.layers, "", "hold");
    expect(holds.matchedCount).toBeGreaterThan(0);
    expect(holds.matchedCount).toBeLessThan(all.totalCount);

    const active = filterCelSheetLayers(sheet.layers, "", "active");
    expect(active.matchedCount).toBeGreaterThan(0);

    const blanks = filterCelSheetLayers(sheet.layers, "", "blank");
    expect(blanks.totalCount).toBe(all.totalCount);

    const byLayer = filterCelSheetLayers(sheet.layers, "口", "all");
    expect(byLayer.matchedCount).toBeGreaterThan(0);
    expect(
      byLayer.layers.filter((l) => l.name === "口").reduce((sum, l) => sum + l.exposures.length, 0),
    ).toBeGreaterThan(0);

    const none = filterCelSheetLayers(sheet.layers, "存在しないキーワードXYZ", "all");
    expect(none.matchedCount).toBe(0);
  });

  it("シナリオ 3: 定番タイミングレシピ CRUD・既定 3 種保護・★先頭固定・既存 Undo/Redo 連携・破損復旧", () => {
    expect(BUILT_IN_CEL_RECIPES).toHaveLength(3);
    for (const bi of BUILT_IN_CEL_RECIPES) {
      expect(isReservedCelRecipeName(bi.name)).toBe(true);
      expect(
        upsertCustomCelRecipe([], {
          name: bi.name,
          note: "上書き試行",
          fps: 24,
          totalFrames: 24,
          layers: bi.layers,
        }).ok,
      ).toBe(false);
      expect(deleteCustomCelRecipe([], bi.name).deleted).toBe(false);
    }

    const baseSheet = getCelTimesheetState();
    const saved = upsertCustomCelRecipe([], {
      name: "挨拶カット定番",
      note: "セリフ冒頭の口パク構成",
      fps: baseSheet.fps,
      totalFrames: baseSheet.totalFrames,
      layers: extractCelRecipeLayers(baseSheet),
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const fav = toggleFavoriteCelRecipe(saved.recipes, "挨拶カット定番");
    const all = getAllCelRecipes(fav);
    expect(all[0]?.name).toBe("挨拶カット定番");
    expect(all[0]?.favorite).toBe(true);
    expect(filterCelRecipes(all, "セリフ").map((r) => r.name)).toContain("挨拶カット定番");

    // 既定レシピを importFromXdtsText 経由で適用し、既存 Undo/Redo で往復できることを確認
    const origLayerCount = getCelTimesheetState().layers.length;
    const origUndoCount = getCelTimesheetState().undoCount;
    const targetRecipe = BUILT_IN_CEL_RECIPES[2]; // 静寂・止め芝居
    const xdts = celRecipeToXdtsText(
      targetRecipe.layers,
      targetRecipe.fps,
      targetRecipe.totalFrames,
    );
    const applied = celTimesheetActions.importFromXdtsText(xdts);
    expect(applied.ok).toBe(true);
    expect(getCelTimesheetState().undoCount).toBe(origUndoCount + 1);
    expect(getCelTimesheetState().layers.some((l) => l.name === "口")).toBe(true);
    expect(
      getCelTimesheetState()
        .layers.find((l) => l.name === "口")
        ?.exposures.some((e) => e.cellKey === null),
    ).toBe(true);

    const undoRes = celTimesheetActions.undo();
    expect(undoRes.ok).toBe(true);
    expect(getCelTimesheetState().layers.length).toBe(origLayerCount);
    const redoRes = celTimesheetActions.redo();
    expect(redoRes.ok).toBe(true);

    // 破損 localStorage 復旧
    if (typeof window !== "undefined") {
      window.localStorage.setItem(CEL_RECIPE_STORAGE_KEY, "{broken");
      expect(loadCustomCelRecipes()).toEqual([]);
    }
  });

  it("シナリオ 4: 進行表 3 形式書出（0 件抑止・BOM・数式防御・内部 ID 非露出）と JSON 安全取込", () => {
    expect(exportCelSheetMarkdown({ fps: 24, totalFrames: 24, layers: [] }).ok).toBe(false);
    expect(exportCelSheetCsv({ fps: 24, totalFrames: 24, layers: [] }).ok).toBe(false);
    expect(exportCelSheetJson({ fps: 24, totalFrames: 24, layers: [] }).ok).toBe(false);

    const sheet = createDefaultCelTimesheetState();
    const sheetWithFormula = {
      ...sheet,
      layers: sheet.layers.map((l) =>
        l.id === "mouth" ? { ...l, cellLabels: { ...l.cellLabels, M_a: "=HYPERLINK(1)" } } : l,
      ),
    };
    const md = exportCelSheetMarkdown(sheetWithFormula);
    const csv = exportCelSheetCsv(sheetWithFormula);
    const json = exportCelSheetJson(sheetWithFormula);
    expect(md.ok && csv.ok && json.ok).toBe(true);
    if (!md.ok || !csv.ok || !json.ok) return;

    expect(csv.text.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv.text).toContain("'=HYPERLINK(1)");
    expect(escapeCsvCell("+123")).toBe("'+123");
    expect(json.text).toContain(CEL_PACK_SCHEMA);
    expect(json.text).toContain(`"version": ${CEL_PACK_VERSION}`);

    // 内部 ID 非露出
    const idRe = /"layerId"|"runId"|"cellKey"|"id"|m_0|e_1/;
    expect(idRe.test(md.text)).toBe(false);
    expect(idRe.test(csv.text)).toBe(false);
    expect(idRe.test(json.text)).toBe(false);

    // 破損防御
    expect(importCelSheetPack("", [], 24, "skip").ok).toBe(false);
    expect(importCelSheetPack("{broken", [], 24, "skip").ok).toBe(false);
    expect(
      importCelSheetPack(JSON.stringify({ schema: "other", version: 1 }), [], 24, "skip").ok,
    ).toBe(false);

    // 重複 3 方針＋既定保護＋範囲/尺/制御文字補正
    const existing = [
      {
        name: "マイ定番",
        note: "元メモ",
        favorite: false,
        builtIn: false,
        fps: 24,
        totalFrames: 24,
        layers: BUILT_IN_CEL_RECIPES[0].layers,
      },
    ];
    const dirty = JSON.stringify({
      schema: CEL_PACK_SCHEMA,
      version: CEL_PACK_VERSION,
      fps: 24,
      totalFrames: 24,
      recipes: [
        {
          name: "マイ定番",
          note: "更新\u0007メモ",
          fps: 24,
          totalFrames: 99,
          layers: [
            {
              name: "口",
              exposures: [{ startFrame: -5, durationFrames: 0, cellLabel: "口A", hold: "yes" }],
            },
          ],
        },
        {
          name: "会話標準（2コマ打ち）",
          note: "既定衝突",
          fps: 24,
          totalFrames: 24,
          layers: BUILT_IN_CEL_RECIPES[0].layers,
        },
        { name: "   ", note: "空名無効", fps: 24, totalFrames: 24, layers: [] },
      ],
    });

    const skipRes = importCelSheetPack(dirty, existing, 24, "skip");
    expect(skipRes.ok).toBe(true);
    if (skipRes.ok) {
      expect(skipRes.summary.skipped).toBe(2);
      expect(skipRes.summary.protectedBuiltIn).toBe(1);
      expect(skipRes.summary.invalid).toBe(1);
      expect(skipRes.recipes.find((r) => r.name === "マイ定番")?.note).toBe("元メモ");
    }

    const overwriteRes = importCelSheetPack(dirty, existing, 24, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    if (overwriteRes.ok) {
      expect(overwriteRes.summary.overwritten).toBe(1);
      expect(overwriteRes.summary.normalized).toBeGreaterThan(0);
      const updated = overwriteRes.recipes.find((r) => r.name === "マイ定番");
      expect(updated?.note).toBe("更新メモ");
      expect(updated?.totalFrames).toBe(24);
      expect(updated?.layers[0]?.exposures[0]?.startFrame).toBe(0);
      expect(updated?.layers[0]?.exposures[0]?.durationFrames).toBe(1);
    }

    const renameRes = importCelSheetPack(dirty, existing, 24, "rename");
    expect(renameRes.ok).toBe(true);
    if (renameRes.ok) {
      expect(renameRes.summary.renamed).toBe(2);
      expect(renameRes.recipes.some((r) => r.name === "マイ定番 (2)")).toBe(true);
      expect(renameRes.recipes.some((r) => r.name === "会話標準（2コマ打ち） (2)")).toBe(true);
    }
  });
});
