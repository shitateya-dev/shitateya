import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyManualMouthEdit,
  buildCelExposureSheet,
  createStarterLipsyncEvalDocument,
  reproposeBlinkChannel,
  reproposeMouthChannel,
  toggleLockedHoldFrame,
  verifyCharacterMouthIsolation,
} from "../features/storyboard/lipsyncEvalEngine";
import {
  BUILT_IN_LIPSYNC_RECIPES,
  buildLipsyncExportPayload,
  CSV_UTF8_BOM,
  countLipsyncTimingDiffs,
  deleteCustomLipsyncRecipe,
  escapeCsvCell,
  exportLipsyncCsv,
  exportLipsyncJson,
  exportLipsyncMarkdown,
  extractLipsyncTimingParams,
  filterCelExposureRows,
  filterLipsyncRecipes,
  importLipsyncJson,
  LIPSYNC_EXPORT_SCHEMA,
  LIPSYNC_EXPORT_VERSION,
  LIPSYNC_HISTORY_LIMIT,
  LIPSYNC_TIMING_RECIPES_STORAGE_KEY,
  listAllLipsyncRecipes,
  loadCustomLipsyncRecipes,
  normalizeLipsyncTimingParams,
  saveCustomLipsyncRecipes,
  toggleFavoriteLipsyncRecipe,
  upsertCustomLipsyncRecipe,
} from "../features/storyboard/lipsyncEvalExport";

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
      map.set(key, value);
    },
  };
}

describe("Issue #930 口パク・まばたき評価 実用ツール群", () => {
  it("シナリオ1: 6項目レシピ保存・永続化・破損復旧・既定3種保護・★先頭固定・検索・隔離保護維持", () => {
    const storage = createMemoryStorage();
    expect(BUILT_IN_LIPSYNC_RECIPES).toHaveLength(3);

    // 既定レシピと同名保存・編集・削除を拒否
    const dupBuiltIn = upsertCustomLipsyncRecipe([], {
      name: BUILT_IN_LIPSYNC_RECIPES[0].name,
      note: "上書き試行",
      params: { silenceGateThreshold: 0.1 },
    });
    expect(dupBuiltIn.ok).toBe(false);
    expect(dupBuiltIn.messageJa).toContain("保護対象");

    const delBuiltIn = deleteCustomLipsyncRecipe([], BUILT_IN_LIPSYNC_RECIPES[1].name);
    expect(delBuiltIn.ok).toBe(false);

    // 自作レシピ2件を保存し永続化・再読込
    const first = upsertCustomLipsyncRecipe([], {
      name: "朝の独白",
      note: "ささやき声向け",
      params: {
        silenceGateThreshold: 0.06,
        vowelSensitivity: 1.3,
        minHoldFrames: 2,
        minPauseFrames: 9,
        blinkCadenceFrames: 44,
        blinkSensitivity: 1.2,
      },
    });
    expect(first.ok).toBe(true);

    const second = upsertCustomLipsyncRecipe(first.recipes, {
      name: "叫び掛け合い",
      note: "環境音強め",
      params: {
        silenceGateThreshold: 0.15,
        vowelSensitivity: 0.8,
        minHoldFrames: 4,
        minPauseFrames: 14,
        blinkCadenceFrames: 26,
        blinkSensitivity: 0.9,
      },
    });
    expect(second.ok).toBe(true);
    saveCustomLipsyncRecipes(second.recipes, storage);

    const reloaded = loadCustomLipsyncRecipes(storage);
    expect(reloaded.recovered).toBe(false);
    expect(reloaded.recipes).toHaveLength(2);

    // ★お気に入り登録した自作レシピが一覧先頭に固定される
    const fav = toggleFavoriteLipsyncRecipe(reloaded.recipes, "朝の独白");
    expect(fav.ok).toBe(true);
    const listed = listAllLipsyncRecipes(fav.recipes);
    expect(listed[0]?.name).toBe("朝の独白");
    expect(listed[0]?.favorite).toBe(true);

    // 名前・メモ検索
    const searchedByNote = filterLipsyncRecipes(listed, "環境音強め");
    expect(searchedByNote).toHaveLength(1);
    expect(searchedByNote[0]?.name).toBe("叫び掛け合い");

    // 破損データからの安全復旧
    storage.setItem(LIPSYNC_TIMING_RECIPES_STORAGE_KEY, "{broken-json");
    const recovered = loadCustomLipsyncRecipes(storage);
    expect(recovered.recovered).toBe(true);
    expect(recovered.recipes).toEqual([]);

    // レシピ適用後も別人物混入0件・手直し保護・止め保護を維持
    let doc = createStarterLipsyncEvalDocument();
    doc = applyManualMouthEdit(doc, 10, "a");
    doc = toggleLockedHoldFrame(doc, 12, "演技止め");
    const appliedRecipe = fav.recipes.find((r) => r.name === "朝の独白");
    expect(appliedRecipe).toBeDefined();
    const appliedParams = appliedRecipe?.params;
    if (!appliedParams) throw new Error("recipe not found");
    doc = reproposeMouthChannel(doc, {
      silenceGateThreshold: appliedParams.silenceGateThreshold,
      vowelSensitivity: appliedParams.vowelSensitivity,
      minHoldFrames: appliedParams.minHoldFrames,
    });
    doc = reproposeBlinkChannel(doc, {
      minPauseFrames: appliedParams.minPauseFrames,
      blinkCadenceFrames: appliedParams.blinkCadenceFrames,
      blinkSensitivity: appliedParams.blinkSensitivity,
    });
    const audit = verifyCharacterMouthIsolation(doc);
    expect(audit.foreignCharacterMixCount).toBe(0);
    expect(audit.lockedHoldPreservedCount).toBe(audit.lockedHoldTotalCount);
    expect(audit.manualEditedPreservedCount).toBe(audit.manualEditedTotalCount);
    expect(doc.manualEditedFrames.mouth[10]).toBe("a");
    expect(doc.lockedHoldFrames[12]).toBeDefined();
  });

  it("シナリオ2: 2案A/B差分項目数の正確な算出と履歴上限50段", () => {
    const doc = createStarterLipsyncEvalDocument();
    const base = extractLipsyncTimingParams(doc.mouthParams, doc.blinkParams);
    expect(countLipsyncTimingDiffs(base, base)).toBe(0);

    const diffTwo = {
      ...base,
      silenceGateThreshold: 0.14,
      blinkCadenceFrames: 50,
    };
    expect(countLipsyncTimingDiffs(base, diffTwo)).toBe(2);

    const diffAllSix = {
      silenceGateThreshold: 0.18,
      vowelSensitivity: 1.5,
      minHoldFrames: 5,
      minPauseFrames: 18,
      blinkCadenceFrames: 64,
      blinkSensitivity: 1.4,
    };
    expect(countLipsyncTimingDiffs(base, diffAllSix)).toBe(6);
    expect(LIPSYNC_HISTORY_LIMIT).toBe(50);
  });

  it("シナリオ3: セル露出指定プレビュー状態絞り込み（すべて/手直し/止め固定/まばたき/発話中・0件判定）", () => {
    let doc = createStarterLipsyncEvalDocument();
    const initialRows = buildCelExposureSheet(doc);
    expect(
      filterCelExposureRows(
        initialRows,
        doc.mouthFrames,
        doc.blinkFrames,
        doc.sample.frames,
        "all",
      ),
    ).toHaveLength(120);

    const speechRows = filterCelExposureRows(
      initialRows,
      doc.mouthFrames,
      doc.blinkFrames,
      doc.sample.frames,
      "speech",
    );
    expect(speechRows.length).toBeGreaterThan(0);

    const blinkRows = filterCelExposureRows(
      initialRows,
      doc.mouthFrames,
      doc.blinkFrames,
      doc.sample.frames,
      "blink",
    );
    expect(blinkRows.length).toBeGreaterThan(0);

    // 初期化直後の手直しは0件（ただしstarterに既存手動がある場合はそれを尊重し、追加後の増加を検証）
    const manualBefore = filterCelExposureRows(
      initialRows,
      doc.mouthFrames,
      doc.blinkFrames,
      doc.sample.frames,
      "manual",
    ).length;
    const lockedBefore = filterCelExposureRows(
      initialRows,
      doc.mouthFrames,
      doc.blinkFrames,
      doc.sample.frames,
      "locked_hold",
    ).length;

    doc = applyManualMouthEdit(doc, 15, "o");
    doc = toggleLockedHoldFrame(doc, 22, "固定テスト");
    const updatedRows = buildCelExposureSheet(doc);
    expect(
      filterCelExposureRows(
        updatedRows,
        doc.mouthFrames,
        doc.blinkFrames,
        doc.sample.frames,
        "manual",
      ).length,
    ).toBe(manualBefore + 1);
    expect(
      filterCelExposureRows(
        updatedRows,
        doc.mouthFrames,
        doc.blinkFrames,
        doc.sample.frames,
        "locked_hold",
      ).length,
    ).toBe(lockedBefore + 1);
  });

  it("シナリオ4: 3形式書出（BOM・数式防御・内部ID非露出）とJSON安全取込（3方針・補正・破損防御）", () => {
    const doc = createStarterLipsyncEvalDocument();
    const rows = buildCelExposureSheet(doc);
    const customRes = upsertCustomLipsyncRecipe([], {
      name: "検品共有用",
      note: "=cmd|'/C calc'!A0\u0007メモ",
      params: { silenceGateThreshold: 0.09, blinkCadenceFrames: 34 },
    });
    expect(customRes.ok).toBe(true);
    expect(customRes.adjustedCount).toBeGreaterThan(0);

    const payload = buildLipsyncExportPayload({
      doc,
      characterNameJa: doc.characters[0].characterNameJa,
      expressionNameJa: doc.characters[0].expressions[0].expressionNameJa,
      adoptedVersionLabelJa: doc.characters[0].adoptedVersionLabelJa,
      cutCodeJa: doc.characters[0].cutCodeJa,
      activeSlotLabel: "案A",
      rows,
      customRecipes: customRes.recipes,
      exportedAtIso: "2026-12-23T09:00:00.000Z",
    });

    const md = exportLipsyncMarkdown(payload);
    const csv = exportLipsyncCsv(payload);
    const json = exportLipsyncJson(payload);

    // CSV UTF-8 BOM + 数式インジェクション防御
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell("+123")).toBe("'+123");
    expect(escapeCsvCell("-45")).toBe("'-45");
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");
    expect(escapeCsvCell('a,b"c')).toBe('"a,b""c"');

    // JSON schema / version
    const parsedJson = JSON.parse(json) as { schema: string; version: number };
    expect(parsedJson.schema).toBe(LIPSYNC_EXPORT_SCHEMA);
    expect(parsedJson.version).toBe(LIPSYNC_EXPORT_VERSION);

    // 内部ID非露出チェック（全3形式）
    const idKeyRegex =
      /"(?:id|key|characterId|expressionId|cutId|sampleId|ownerCharacterId|eyeOwnerCharacterId)"/;
    const idValueRegex = /\b(?:char|exp|cut|wb|smp)_[a-z0-9_]+/i;
    for (const out of [md, csv, json]) {
      expect(idKeyRegex.test(out)).toBe(false);
      expect(idValueRegex.test(out)).toBe(false);
    }

    // 破損・不正スキーマ・空入力でも非破壊
    const badInputs = [
      "",
      "{broken",
      "[]",
      JSON.stringify({ schema: "other", version: 99, recipes: [] }),
    ];
    for (const bad of badInputs) {
      const res = importLipsyncJson(bad, customRes.recipes, "overwrite");
      expect(res.ok).toBe(false);
      expect(res.recipes).toEqual(customRes.recipes);
    }

    // 重複3方針＋既定保護＋範囲外・非有限値補正
    const pack = JSON.stringify({
      schema: LIPSYNC_EXPORT_SCHEMA,
      version: LIPSYNC_EXPORT_VERSION,
      recipes: [
        {
          name: BUILT_IN_LIPSYNC_RECIPES[0].name,
          note: "既定上書き試行",
          favorite: false,
          params: { silenceGateThreshold: 0.12 },
        },
        {
          name: "検品共有用",
          note: "更新メモ",
          favorite: true,
          params: {
            silenceGateThreshold: 9.9,
            vowelSensitivity: Number.NaN,
            minHoldFrames: 99,
            minPauseFrames: -5,
            blinkCadenceFrames: 11,
            blinkSensitivity: 2.5,
          },
        },
      ],
    });

    const skipRes = importLipsyncJson(pack, customRes.recipes, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.protectedCount).toBe(1);
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.recipes[0]?.note).not.toBe("更新メモ");

    const overwriteRes = importLipsyncJson(pack, customRes.recipes, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.protectedCount).toBe(1);
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.adjustedCount).toBeGreaterThanOrEqual(5);
    const updated = overwriteRes.recipes.find((r) => r.name === "検品共有用");
    expect(updated).toBeDefined();
    if (!updated) throw new Error("updated recipe not found");
    expect(updated.params.silenceGateThreshold).toBe(0.2);
    expect(updated.params.minHoldFrames).toBe(5);
    expect(updated.params.minPauseFrames).toBe(4);
    expect(updated.params.blinkCadenceFrames).toBe(18);
    expect(updated.params.blinkSensitivity).toBe(1.5);

    const renameRes = importLipsyncJson(pack, customRes.recipes, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(2);
    expect(renameRes.recipes.length).toBe(customRes.recipes.length + 2);

    // normalize直接境界確認
    const normCheck = normalizeLipsyncTimingParams({
      silenceGateThreshold: 0.001,
      vowelSensitivity: 5,
      minHoldFrames: 0,
      minPauseFrames: 99,
      blinkCadenceFrames: 37,
      blinkSensitivity: 0.1,
    });
    expect(normCheck.params.silenceGateThreshold).toBe(0.02);
    expect(normCheck.params.vowelSensitivity).toBe(1.6);
    expect(normCheck.params.minHoldFrames).toBe(1);
    expect(normCheck.params.minPauseFrames).toBe(20);
    expect(normCheck.params.blinkCadenceFrames).toBe(38);
    expect(normCheck.params.blinkSensitivity).toBe(0.5);
    expect(normCheck.adjustedCount).toBe(6);
  });

  it("シナリオ5: 画面実装の視認性・重複ラベル・禁則パターン衛生確認", () => {
    const panelPath = resolve(process.cwd(), "src/features/storyboard/LipsyncEvalPanel.tsx");
    const source = readFileSync(panelPath, "utf-8");

    expect(source).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(source).not.toMatch(/disabled:opacity-[0-9]{1,2}\b/);
    expect(source).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(source).not.toContain("opacity-80 hover:opacity-100");

    // 「重複時の扱い」ラベル単一かつ select に重複 aria-label なし
    expect(source.match(/重複時の扱い/g)?.length ?? 0).toBe(1);
    const selectIdx = source.indexOf('data-testid="lipsync-import-policy-select"');
    expect(selectIdx).toBeGreaterThan(-1);
    const selectSnippet = source.slice(selectIdx, selectIdx + 240);
    expect(selectSnippet).not.toContain("aria-label=");
  });
});
