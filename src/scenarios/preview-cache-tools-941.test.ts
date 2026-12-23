import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILT_IN_CACHE_RECIPES,
  buildCacheDiagnosticsExportPayload,
  CSV_UTF8_BOM,
  deleteCustomCacheRecipe,
  escapeCsvCell,
  exportCacheDiagnosticsCsv,
  exportCacheDiagnosticsJson,
  exportCacheDiagnosticsMarkdown,
  filterCacheRecipes,
  filterCacheSegments,
  importCacheDiagnosticsJson,
  listAllCacheRecipes,
  loadCustomCacheRecipes,
  normalizeCacheBudgets,
  PREVIEW_CACHE_EXPORT_SCHEMA,
  PREVIEW_CACHE_EXPORT_VERSION,
  PREVIEW_CACHE_HISTORY_LIMIT,
  PREVIEW_CACHE_RECIPES_STORAGE_KEY,
  saveCustomCacheRecipes,
  stripAbsolutePathsFromLabel,
  toggleFavoriteCacheRecipe,
  upsertCustomCacheRecipe,
} from "../features/timeline/previewCacheDiagnosticsExport";
import type {
  PreviewCachePlan,
  SegmentSourceDependency,
} from "../features/timeline/previewCacheStore";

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

function makePlanFixture(): {
  plan: PreviewCachePlan;
  deps: SegmentSourceDependency[];
  invalidatedSet: Set<number>;
} {
  const plan: PreviewCachePlan = {
    projectId: "proj_secret_internal_941",
    width: 1920,
    height: 1080,
    fps: 30,
    segmentDurationMs: 2_000,
    totalDurationMs: 8_000,
    readyCount: 2,
    totalCount: 4,
    segments: [
      { index: 0, startMs: 0, endMs: 2_000, hash: "hash_001_internal", state: "ready" },
      { index: 1, startMs: 2_000, endMs: 4_000, hash: "hash_002_internal", state: "ready" },
      { index: 2, startMs: 4_000, endMs: 6_000, hash: "hash_003_internal", state: "error" },
      { index: 3, startMs: 6_000, endMs: 8_000, hash: "hash_004_internal", state: "pending" },
    ],
  };
  const deps: SegmentSourceDependency[] = [
    {
      segmentIndex: 0,
      startMs: 0,
      endMs: 2_000,
      sourcePaths: ["/home/alice/videos/intro.mp4"],
      sourceLabels: ["/home/alice/videos/intro.mp4"],
      includesCompoundClip: false,
    },
    {
      segmentIndex: 1,
      startMs: 2_000,
      endMs: 4_000,
      sourcePaths: ["C:\\Users\\alice\\clips\\scene2.mov"],
      sourceLabels: ["C:\\Users\\alice\\clips\\scene2.mov"],
      includesCompoundClip: true,
    },
    {
      segmentIndex: 2,
      startMs: 4_000,
      endMs: 6_000,
      sourcePaths: ["/Users/alice/title.png"],
      sourceLabels: ["タイトルロゴ"],
      includesCompoundClip: false,
    },
    {
      segmentIndex: 3,
      startMs: 6_000,
      endMs: 8_000,
      sourcePaths: [],
      sourceLabels: [],
      includesCompoundClip: false,
    },
  ];
  return { plan, deps, invalidatedSet: new Set([1]) };
}

describe("Issue #941 プレビューキャッシュ診断 実用ツール群", () => {
  it("シナリオ1: 区間キャッシュ一覧の語句検索・状態絞り込み（すべて/キャッシュ済/無効化/未キャッシュ/0件）", () => {
    const { plan, deps, invalidatedSet } = makePlanFixture();

    expect(filterCacheSegments(plan.segments, deps, invalidatedSet, "", "all")).toHaveLength(4);
    expect(filterCacheSegments(plan.segments, deps, invalidatedSet, "", "ready")).toHaveLength(1);
    expect(
      filterCacheSegments(plan.segments, deps, invalidatedSet, "", "invalidated"),
    ).toHaveLength(2);
    expect(filterCacheSegments(plan.segments, deps, invalidatedSet, "", "uncached")).toHaveLength(
      1,
    );

    // 素材名・時刻・区間番号検索（絶対パスがサニタイズされたベース名で検索可能）
    expect(filterCacheSegments(plan.segments, deps, invalidatedSet, "intro", "all")).toHaveLength(
      1,
    );
    expect(filterCacheSegments(plan.segments, deps, invalidatedSet, "00:04", "all")).toHaveLength(
      2,
    );
    expect(
      filterCacheSegments(plan.segments, deps, invalidatedSet, "00:04 – 00:06", "all"),
    ).toHaveLength(1);
    expect(filterCacheSegments(plan.segments, deps, invalidatedSet, "区間 4", "all")).toHaveLength(
      1,
    );
    expect(
      filterCacheSegments(plan.segments, deps, invalidatedSet, "存在しない素材", "all"),
    ).toHaveLength(0);
  });

  it("シナリオ2: 自作診断基準レシピ永続化・破損復旧・既定2種保護・★先頭固定・検索・履歴上限50段", () => {
    const storage = createMemoryStorage();
    expect(BUILT_IN_CACHE_RECIPES).toHaveLength(2);
    expect(PREVIEW_CACHE_HISTORY_LIMIT).toBe(50);

    // 既定基準への上書き・削除拒否
    const dupShort = upsertCustomCacheRecipe([], {
      name: BUILT_IN_CACHE_RECIPES[0].name,
      note: "上書き試行",
      profile: "short_form",
      budgets: { maxDisplayWaitMs: 2_000 },
    });
    expect(dupShort.ok).toBe(false);
    expect(dupShort.messageJa).toContain("保護対象");

    const delLong = deleteCustomCacheRecipe([], BUILT_IN_CACHE_RECIPES[1].name);
    expect(delLong.ok).toBe(false);

    // 自作2件保存→永続化→再読込
    const first = upsertCustomCacheRecipe([], {
      name: "CM厳格検品",
      note: "15秒CMの厳格基準",
      profile: "short_form",
      budgets: {
        maxDisplayWaitMs: 2_500,
        maxDroppedFrames: 0,
        maxPeakMemoryMb: 768,
        maxExportDurationMs: 8_000,
        minCacheHitRatioAfterEdit: 0.7,
      },
    });
    expect(first.ok).toBe(true);

    const second = upsertCustomCacheRecipe(first.recipes, {
      name: "長尺ドラマ基準",
      note: "60分番組の編集確認用",
      profile: "long_form",
      budgets: {
        maxDisplayWaitMs: 5_000,
        maxDroppedFrames: 2,
        maxPeakMemoryMb: 2_048,
        maxExportDurationMs: 30_000,
        minCacheHitRatioAfterEdit: 0.8,
      },
    });
    expect(second.ok).toBe(true);
    saveCustomCacheRecipes(second.recipes, storage);

    const reloaded = loadCustomCacheRecipes(storage);
    expect(reloaded.recovered).toBe(false);
    expect(reloaded.recipes).toHaveLength(2);

    // ★お気に入り先頭固定 & 検索
    const fav = toggleFavoriteCacheRecipe(reloaded.recipes, "CM厳格検品");
    expect(fav.ok).toBe(true);
    const listed = listAllCacheRecipes(fav.recipes);
    expect(listed[0]?.name).toBe("CM厳格検品");
    expect(listed[0]?.favorite).toBe(true);

    const byNote = filterCacheRecipes(listed, "番組");
    expect(byNote).toHaveLength(1);
    expect(byNote[0]?.name).toBe("長尺ドラマ基準");

    // 破損データ安全復旧
    storage.setItem(PREVIEW_CACHE_RECIPES_STORAGE_KEY, "{broken-json");
    const recovered = loadCustomCacheRecipes(storage);
    expect(recovered.recovered).toBe(true);
    expect(recovered.recipes).toEqual([]);
  });

  it("シナリオ3: 3形式書出（BOM・数式防御・内部ID/絶対パス非露出）とJSON安全取込（3方針・補正・破損防御）", () => {
    const { plan, deps, invalidatedSet } = makePlanFixture();
    const customRes = upsertCustomCacheRecipe([], {
      name: "共有テスト基準",
      note: "=cmd|'/C calc'!A0\u0007 /home/alice/secret.txt",
      profile: "short_form",
      budgets: { maxDisplayWaitMs: 3_000 },
    });
    expect(customRes.ok).toBe(true);
    expect(customRes.adjustedCount).toBeGreaterThan(0);

    expect(stripAbsolutePathsFromLabel("/home/alice/videos/intro.mp4")).toBe("intro.mp4");
    expect(stripAbsolutePathsFromLabel("C:\\Users\\alice\\clips\\scene2.mov")).toBe("scene2.mov");
    expect(stripAbsolutePathsFromLabel("file:///tmp/movie.mp4")).toBe("movie.mp4");

    const payload = buildCacheDiagnosticsExportPayload({
      plan,
      activeProfile: "short_form",
      activeRecipeName: "共有テスト基準",
      overallVerdictLabelJa: "要確認（超過あり）",
      staleCount: 0,
      hitRatioPercent: 50,
      metricRows: [
        {
          labelJa: "表示待ち時間",
          beforeDisplay: "1200.0ms",
          afterDisplay: "400.0ms",
          budgetDisplay: "3000.0ms 以下",
          statusLabelJa: "合格",
        },
      ],
      segments: plan.segments,
      dependencies: deps,
      invalidatedSet,
      customRecipes: customRes.recipes,
      exportedAtIso: "2026-12-23T09:00:00.000Z",
    });

    const md = exportCacheDiagnosticsMarkdown(payload);
    const csv = exportCacheDiagnosticsCsv(payload);
    const json = exportCacheDiagnosticsJson(payload);

    // CSV UTF-8 BOM + 数式防御
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell("+10")).toBe("'+10");
    expect(escapeCsvCell("-5")).toBe("'-5");
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");
    expect(escapeCsvCell('a,b"c')).toBe('"a,b""c"');

    // JSON schema / version
    const parsed = JSON.parse(json) as { schema: string; version: number };
    expect(parsed.schema).toBe(PREVIEW_CACHE_EXPORT_SCHEMA);
    expect(parsed.version).toBe(PREVIEW_CACHE_EXPORT_VERSION);

    // 内部記号・絶対パス完全非露出チェック（全3形式）
    const idKeyRegex = /"(?:id|key|projectId|hash|mediaUrl|sourcePaths|clipId|segmentId|trackId)"/;
    const secretValRegex =
      /proj_secret_internal_941|hash_00\d_internal|\/home\/|\/Users\/|C:\\|file:\/\//i;
    for (const out of [md, csv, json]) {
      expect(idKeyRegex.test(out)).toBe(false);
      expect(secretValRegex.test(out)).toBe(false);
    }

    // 破損・不正スキーマ・空入力でも非破壊
    for (const bad of [
      "",
      "{broken",
      "[]",
      JSON.stringify({ schema: "other", version: 9, recipes: [] }),
    ]) {
      const res = importCacheDiagnosticsJson(bad, customRes.recipes, "overwrite");
      expect(res.ok).toBe(false);
      expect(res.recipes).toEqual(customRes.recipes);
    }

    // 重複3方針＋既定保護＋範囲外・非有限値補正
    const pack = JSON.stringify({
      schema: PREVIEW_CACHE_EXPORT_SCHEMA,
      version: PREVIEW_CACHE_EXPORT_VERSION,
      recipes: [
        {
          name: BUILT_IN_CACHE_RECIPES[0].name,
          note: "既定上書き試行",
          profile: "short_form",
          favorite: false,
          budgets: { maxDisplayWaitMs: 999 },
        },
        {
          name: "共有テスト基準",
          note: "更新メモ",
          profile: "long_form",
          favorite: true,
          budgets: {
            maxDisplayWaitMs: 999_999,
            maxDroppedFrames: -5,
            maxPeakMemoryMb: Number.NaN,
            maxExportDurationMs: 100,
            minCacheHitRatioAfterEdit: 5.0,
          },
        },
      ],
    });

    const skipRes = importCacheDiagnosticsJson(pack, customRes.recipes, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.protectedCount).toBe(1);
    expect(skipRes.skippedCount).toBe(2);

    const overwriteRes = importCacheDiagnosticsJson(pack, customRes.recipes, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.protectedCount).toBe(1);
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.adjustedCount).toBeGreaterThanOrEqual(5);
    const updated = overwriteRes.recipes.find((r) => r.name === "共有テスト基準");
    expect(updated).toBeDefined();
    if (!updated) throw new Error("updated recipe not found");
    expect(updated.budgets.maxDisplayWaitMs).toBe(60_000);
    expect(updated.budgets.maxDroppedFrames).toBe(0);
    expect(updated.budgets.maxExportDurationMs).toBe(1_000);
    expect(updated.budgets.minCacheHitRatioAfterEdit).toBe(1.0);

    const renameRes = importCacheDiagnosticsJson(pack, customRes.recipes, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamedCount).toBe(2);
    expect(renameRes.recipes.length).toBe(customRes.recipes.length + 2);

    const norm = normalizeCacheBudgets({
      maxDisplayWaitMs: 10,
      maxDroppedFrames: 200,
      maxPeakMemoryMb: 50,
      maxExportDurationMs: 999_999,
      minCacheHitRatioAfterEdit: 0.01,
    });
    expect(norm.budgets.maxDisplayWaitMs).toBe(200);
    expect(norm.budgets.maxDroppedFrames).toBe(60);
    expect(norm.budgets.maxPeakMemoryMb).toBe(128);
    expect(norm.budgets.maxExportDurationMs).toBe(300_000);
    expect(norm.budgets.minCacheHitRatioAfterEdit).toBe(0.1);
    expect(norm.adjustedCount).toBe(5);
  });

  it("シナリオ4: 画面実装の視認性・単一ラベル・禁則パターン衛生確認", () => {
    const panelPath = resolve(
      process.cwd(),
      "src/features/timeline/PreviewCacheDiagnosticsPanel.tsx",
    );
    const source = readFileSync(panelPath, "utf-8");

    expect(source).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(source).not.toMatch(/disabled:opacity-[0-9]{1,2}\b/);
    expect(source).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(source).not.toContain("text-[var(--text-muted)]");

    // 「重複時の扱い」ラベル単一かつ select に重複 aria-label なし
    expect(source.match(/重複時の扱い/g)?.length ?? 0).toBe(1);
    const selectIdx = source.indexOf('data-testid="cache-import-policy-select"');
    expect(selectIdx).toBeGreaterThan(-1);
    const selectSnippet = source.slice(selectIdx, selectIdx + 240);
    expect(selectSnippet).not.toContain("aria-label=");
  });
});
