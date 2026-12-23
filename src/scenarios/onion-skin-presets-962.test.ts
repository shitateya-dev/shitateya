import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createTurnaroundSampleOnionSkinState } from "../features/photo/onionSkinEngine";
import {
  BUILT_IN_ONION_SKIN_RECIPES,
  buildOnionSkinExportPayload,
  CSV_UTF8_BOM,
  countOnionSkinPresetDiffs,
  deleteCustomOnionSkinRecipe,
  escapeCsvCell,
  exportOnionSkinCsv,
  exportOnionSkinJson,
  exportOnionSkinMarkdown,
  extractOnionSkinPresetParams,
  filterOnionSkinFrames,
  filterOnionSkinRecipes,
  importOnionSkinJson,
  listAllOnionSkinRecipes,
  loadCustomOnionSkinRecipes,
  normalizeOnionSkinPresetParams,
  ONION_SKIN_EXPORT_SCHEMA,
  ONION_SKIN_EXPORT_VERSION,
  ONION_SKIN_HISTORY_LIMIT,
  ONION_SKIN_PRESETS_STORAGE_KEY,
  saveCustomOnionSkinRecipes,
  toggleFavoriteOnionSkinRecipe,
  upsertCustomOnionSkinRecipe,
} from "../features/photo/onionSkinPresetStore";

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

describe("Issue #962 オニオンスキン 実用ツール群", () => {
  it("シナリオ1: 8項目透過レシピ保存・永続化・破損復旧・既定3種保護・★先頭固定・検索", () => {
    const storage = createMemoryStorage();
    expect(BUILT_IN_ONION_SKIN_RECIPES).toHaveLength(3);

    // 既定レシピへの上書き・削除拒否
    const dupBuiltIn = upsertCustomOnionSkinRecipe([], {
      name: BUILT_IN_ONION_SKIN_RECIPES[0].name,
      note: "上書き試行",
      params: { beforeCount: 3 },
    });
    expect(dupBuiltIn.ok).toBe(false);
    expect(dupBuiltIn.messageJa).toContain("保護対象");

    const delBuiltIn = deleteCustomOnionSkinRecipe([], BUILT_IN_ONION_SKIN_RECIPES[2].name);
    expect(delBuiltIn.ok).toBe(false);

    // 自作2件保存→永続化→再読込
    const first = upsertCustomOnionSkinRecipe([], {
      name: "動画ラフ用",
      note: "線細め・薄め",
      params: {
        beforeCount: 2,
        afterCount: 2,
        startOpacity: 0.3,
        beforeColor: "#06B6D4",
        afterColor: "#F97316",
        skipHoldFrames: true,
        baseWidthPx: 2,
        stabilization: 60,
      },
    });
    expect(first.ok).toBe(true);

    const second = upsertCustomOnionSkinRecipe(first.recipes, {
      name: "清書確認用",
      note: "濃い赤鉛筆チェック",
      params: {
        beforeCount: 1,
        afterCount: 1,
        startOpacity: 0.7,
        beforeColor: "#8B5CF6",
        afterColor: "#22C55E",
        skipHoldFrames: false,
        baseWidthPx: 6,
        stabilization: 25,
      },
    });
    expect(second.ok).toBe(true);
    saveCustomOnionSkinRecipes(second.recipes, storage);

    const reloaded = loadCustomOnionSkinRecipes(storage);
    expect(reloaded.recovered).toBe(false);
    expect(reloaded.recipes).toHaveLength(2);

    // ★お気に入り先頭固定 & 検索
    const fav = toggleFavoriteOnionSkinRecipe(reloaded.recipes, "動画ラフ用");
    expect(fav.ok).toBe(true);
    const listed = listAllOnionSkinRecipes(fav.recipes);
    expect(listed[0]?.name).toBe("動画ラフ用");
    expect(listed[0]?.favorite).toBe(true);

    const searched = filterOnionSkinRecipes(listed, "赤鉛筆");
    expect(searched).toHaveLength(1);
    expect(searched[0]?.name).toBe("清書確認用");

    // 破損データ安全復旧
    storage.setItem(ONION_SKIN_PRESETS_STORAGE_KEY, "{broken-json");
    const recovered = loadCustomOnionSkinRecipes(storage);
    expect(recovered.recovered).toBe(true);
    expect(recovered.recipes).toEqual([]);
  });

  it("シナリオ2: 2案A/B差分項目数算出と履歴上限50段", () => {
    const sample = createTurnaroundSampleOnionSkinState();
    const base = extractOnionSkinPresetParams(sample.config, sample.pen);
    expect(countOnionSkinPresetDiffs(base, base)).toBe(0);
    expect(ONION_SKIN_HISTORY_LIMIT).toBe(50);

    const diffThree = {
      ...base,
      beforeCount: base.beforeCount === 3 ? 1 : 3,
      startOpacity: base.startOpacity === 0.7 ? 0.2 : 0.7,
      stabilization: base.stabilization === 80 ? 20 : 80,
    };
    expect(countOnionSkinPresetDiffs(base, diffThree)).toBe(3);

    const diffAllEight = {
      beforeCount: base.beforeCount === 0 ? 3 : 0,
      afterCount: base.afterCount === 0 ? 3 : 0,
      startOpacity: base.startOpacity === 0.85 ? 0.1 : 0.85,
      beforeColor: base.beforeColor === "#06B6D4" ? "#8B5CF6" : "#06B6D4",
      afterColor: base.afterColor === "#EC4899" ? "#F97316" : "#EC4899",
      skipHoldFrames: !base.skipHoldFrames,
      baseWidthPx: base.baseWidthPx === 12 ? 2 : 12,
      stabilization: base.stabilization === 95 ? 5 : 95,
    };
    expect(countOnionSkinPresetDiffs(base, diffAllEight)).toBe(8);
  });

  it("シナリオ3: コマ列語句検索・種別絞り込み（すべて/作画コマ/止めコマ・0件判定）", () => {
    const sample = createTurnaroundSampleOnionSkinState();
    const all = filterOnionSkinFrames(sample.frames, sample.drawings, "", "all");
    const drawingOnly = filterOnionSkinFrames(sample.frames, sample.drawings, "", "drawing");
    const holdOnly = filterOnionSkinFrames(sample.frames, sample.drawings, "", "hold");

    expect(all.length).toBe(sample.frames.length);
    expect(drawingOnly.length).toBeGreaterThan(0);
    expect(holdOnly.length).toBeGreaterThan(0);
    expect(drawingOnly.length + holdOnly.length).toBe(all.length);

    expect(
      filterOnionSkinFrames(sample.frames, sample.drawings, "F1", "all").length,
    ).toBeGreaterThan(0);
    expect(
      filterOnionSkinFrames(sample.frames, sample.drawings, "存在しない絵", "all"),
    ).toHaveLength(0);
  });

  it("シナリオ4: 3形式書出（BOM・数式防御・内部ID/絶対パス非露出）とJSON安全取込（3方針・色/範囲補正・破損防御）", () => {
    const sample = createTurnaroundSampleOnionSkinState();
    const customRes = upsertCustomOnionSkinRecipe([], {
      name: "共有テスト",
      note: "=cmd|'/C calc'!A0\u0007 /home/alice/sheet.png",
      params: { beforeCount: 2, beforeColor: "#06b6d4" },
    });
    expect(customRes.ok).toBe(true);
    expect(customRes.adjustedCount).toBeGreaterThan(0);

    const payload = buildOnionSkinExportPayload({
      enabled: sample.config.enabled,
      config: sample.config,
      pen: sample.pen,
      activeSlotLabel: "案A",
      frames: sample.frames,
      drawings: sample.drawings,
      customRecipes: customRes.recipes,
      exportedAtIso: "2026-12-23T09:00:00.000Z",
    });

    const md = exportOnionSkinMarkdown(payload);
    const csv = exportOnionSkinCsv(payload);
    const json = exportOnionSkinJson(payload);

    // CSV UTF-8 BOM + 数式防御
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell("+10")).toBe("'+10");
    expect(escapeCsvCell("-5")).toBe("'-5");
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");
    expect(escapeCsvCell('a,b"c')).toBe('"a,b""c"');

    // JSON schema / version
    const parsed = JSON.parse(json) as { schema: string; version: number };
    expect(parsed.schema).toBe(ONION_SKIN_EXPORT_SCHEMA);
    expect(parsed.version).toBe(ONION_SKIN_EXPORT_VERSION);

    // 内部ID・絶対パス非露出チェック（全3形式）
    const idKeyRegex = /"(?:id|key|frameId|drawingId|projectId)"/;
    const secretRegex = /os_stroke_|\/home\/|\/Users\/|C:\\|file:\/\//i;
    for (const out of [md, csv, json]) {
      expect(idKeyRegex.test(out)).toBe(false);
      expect(secretRegex.test(out)).toBe(false);
    }

    // 破損・不正スキーマ・空入力でも非破壊
    for (const bad of [
      "",
      "{broken",
      "[]",
      JSON.stringify({ schema: "other", version: 9, recipes: [] }),
    ]) {
      const res = importOnionSkinJson(bad, customRes.recipes, "overwrite");
      expect(res.ok).toBe(false);
      expect(res.recipes).toEqual(customRes.recipes);
    }

    // 重複3方針＋既定保護＋範囲・色・非有限値補正
    const pack = JSON.stringify({
      schema: ONION_SKIN_EXPORT_SCHEMA,
      version: ONION_SKIN_EXPORT_VERSION,
      recipes: [
        {
          name: BUILT_IN_ONION_SKIN_RECIPES[0].name,
          note: "既定上書き試行",
          favorite: false,
          params: { beforeCount: 3 },
        },
        {
          name: "共有テスト",
          note: "更新メモ",
          favorite: true,
          params: {
            beforeCount: 99,
            afterCount: -4,
            startOpacity: Number.NaN,
            beforeColor: "not-a-color",
            afterColor: "#0f0",
            skipHoldFrames: "yes",
            baseWidthPx: 999,
            stabilization: 37,
          },
        },
      ],
    });

    const skipRes = importOnionSkinJson(pack, customRes.recipes, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.protectedCount).toBe(1);
    expect(skipRes.skippedCount).toBe(2);

    const overwriteRes = importOnionSkinJson(pack, customRes.recipes, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.protectedCount).toBe(1);
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.adjustedCount).toBeGreaterThanOrEqual(7);
    const updated = overwriteRes.recipes.find((r) => r.name === "共有テスト");
    expect(updated).toBeDefined();
    if (!updated) throw new Error("updated recipe not found");
    expect(updated.params.beforeCount).toBe(3);
    expect(updated.params.afterCount).toBe(0);
    expect(updated.params.beforeColor).toBe("#3B82F6");
    expect(updated.params.afterColor).toBe("#00FF00");
    expect(updated.params.baseWidthPx).toBe(32);
    expect(updated.params.stabilization).toBe(35);

    const renameRes = importOnionSkinJson(pack, customRes.recipes, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(2);
    expect(renameRes.recipes.length).toBe(customRes.recipes.length + 2);

    const norm = normalizeOnionSkinPresetParams({
      beforeCount: -1,
      afterCount: 5,
      startOpacity: 0.99,
      beforeColor: "#abc",
      afterColor: "zzz",
      baseWidthPx: 0,
      stabilization: 150,
    });
    expect(norm.params.beforeCount).toBe(0);
    expect(norm.params.afterCount).toBe(3);
    expect(norm.params.startOpacity).toBe(0.85);
    expect(norm.params.beforeColor).toBe("#AABBCC");
    expect(norm.params.afterColor).toBe("#22C55E");
    expect(norm.params.baseWidthPx).toBe(1);
    expect(norm.params.stabilization).toBe(100);
  });

  it("シナリオ5: 画面実装の視認性・単一ラベル・禁則パターン衛生確認", () => {
    const panelPath = resolve(process.cwd(), "src/features/photo/OnionSkinPanel.tsx");
    const source = readFileSync(panelPath, "utf-8");

    expect(source).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(source).not.toMatch(/disabled:opacity-[0-9]{1,2}\b/);
    expect(source).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(source).not.toContain("text-[var(--text-muted)]");

    // 「重複時の扱い」ラベル単一かつ select に重複 aria-label なし
    expect(source.match(/重複時の扱い/g)?.length ?? 0).toBe(1);
    const selectIdx = source.indexOf('data-testid="onion-skin-import-policy-select"');
    expect(selectIdx).toBeGreaterThan(-1);
    const selectSnippet = source.slice(selectIdx, selectIdx + 240);
    expect(selectSnippet).not.toContain("aria-label=");
  });
});
