import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProductionProgressDashboardPanel } from "../features/storyboard/ProductionProgressDashboardPanel";
import {
  computeProductionProgressReport,
  exportProductionProgressToCsv,
} from "../features/storyboard/productionProgressEngine";
import {
  BUILTIN_PROGRESS_BENCHMARKS,
  compareBenchmarks,
  createBenchmarkHistory,
  DEFAULT_BENCHMARK_VALUES,
  deleteCustomBenchmark,
  evaluateBenchmarkAttainment,
  exportBenchmarkPackJson,
  filterAndSortBenchmarks,
  hasInternalOrPathLeak,
  importBenchmarkPackJson,
  loadProgressBenchmarks,
  MAX_BENCHMARK_HISTORY,
  neutralizeCsvForExport,
  PROGRESS_BENCHMARK_PACK_SCHEMA,
  PROGRESS_BENCHMARK_PACK_VERSION,
  pushBenchmarkHistory,
  redoBenchmarkHistory,
  sanitizeBenchmarkValues,
  sanitizeCsvFormulaCell,
  saveCustomBenchmark,
  saveProgressBenchmarks,
  toggleBenchmarkFavorite,
  undoBenchmarkHistory,
} from "../features/storyboard/progressBenchmarkPresetStore";
import {
  createDefaultStoryboardCuts,
  createStoryboardCut,
} from "../features/storyboard/storyboardEngine";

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
      return map.get(key) ?? null;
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

describe("Issue #1096: 進捗・納品ダッシュボードの納品基準プロフィール管理・比較・共有と視認性改善", () => {
  it("シナリオ1: 組み込み既定3件の保護、独自プロフィールの保存・★先頭固定・検索・永続化・削除・破損復旧", () => {
    const storage = createMemoryStorage();

    // 初期状態は組み込み 3 件
    const initial = loadProgressBenchmarks("proj-1096", storage);
    expect(initial).toHaveLength(3);
    expect(initial.map((p) => p.name)).toEqual(["15秒 CM・広告", "60秒 縦型ショート", "24分 本編"]);

    // 既定プロフィール削除は拒否
    const blockedDelete = deleteCustomBenchmark(initial, BUILTIN_PROGRESS_BENCHMARKS[0].id);
    expect(blockedDelete.deleted).toBe(false);
    expect(blockedDelete.presets).toHaveLength(3);

    // 負の検証: 空名拒否・数値範囲クランプ・不正フィルタ補正・内部ID/パス除去
    expect(
      saveCustomBenchmark(initial, { name: "   ", values: DEFAULT_BENCHMARK_VALUES }).saved,
    ).toBeNull();
    const saved = saveCustomBenchmark(initial, {
      name: "30秒 Web動画 cut_abc123",
      memo: "参考 /home/tester/secret.mp4 配信用",
      values: sanitizeBenchmarkValues({
        targetDurationSeconds: "-5",
        targetApprovalPercent: 180,
        targetFinalizedPercent: -10,
        maxOpenAnnotations: 5000,
        defaultFilterMode: "invalid_mode",
      }),
    });
    const savedPreset = saved.saved;
    expect(savedPreset).not.toBeNull();
    if (!savedPreset) throw new Error("savedPreset must exist");
    expect(hasInternalOrPathLeak(savedPreset.name)).toBe(false);
    expect(hasInternalOrPathLeak(savedPreset.memo)).toBe(false);
    expect(savedPreset.values).toEqual({
      targetDurationSeconds: "",
      targetApprovalPercent: 100,
      targetFinalizedPercent: 0,
      maxOpenAnnotations: 999,
      defaultFilterMode: "all",
    });

    // ★お気に入りトグルで先頭固定＆永続化復元
    const favList = toggleBenchmarkFavorite(saved.presets, savedPreset.id);
    saveProgressBenchmarks("proj-1096", favList, storage);
    const reloaded = loadProgressBenchmarks("proj-1096", storage);
    const sorted = filterAndSortBenchmarks(reloaded, "");
    expect(sorted[0].id).toBe(savedPreset.id);
    expect(sorted[0].favorite).toBe(true);
    expect(filterAndSortBenchmarks(reloaded, "Web動画")).toHaveLength(1);

    // 独自プロフィールは削除可能
    const removed = deleteCustomBenchmark(reloaded, savedPreset.id);
    expect(removed.deleted).toBe(true);
    expect(removed.presets).toHaveLength(3);

    // 破損 JSON からの安全復旧
    storage.setItem("shitateya.storyboard.benchmarkPresets.v1.proj-corrupt", "{broken json");
    const recovered = loadProgressBenchmarks("proj-corrupt", storage);
    expect(recovered).toHaveLength(3);
  });

  it("シナリオ2: 専用 50 手 Undo/Redo 上限・重複抑止・2案 A/B 比較と達成判定", () => {
    let history = createBenchmarkHistory(DEFAULT_BENCHMARK_VALUES);

    // 同一値は重複積載しない
    const unchanged = pushBenchmarkHistory(history, { ...DEFAULT_BENCHMARK_VALUES });
    expect(unchanged.past).toHaveLength(0);

    // 55 回変更しても past は 50 手上限
    for (let i = 1; i <= 55; i += 1) {
      history = pushBenchmarkHistory(history, {
        ...DEFAULT_BENCHMARK_VALUES,
        targetDurationSeconds: String(i),
      });
    }
    expect(history.past).toHaveLength(MAX_BENCHMARK_HISTORY);
    expect(history.present.targetDurationSeconds).toBe("55");

    history = undoBenchmarkHistory(history);
    expect(history.present.targetDurationSeconds).toBe("54");
    expect(history.future).toHaveLength(1);

    history = redoBenchmarkHistory(history);
    expect(history.present.targetDurationSeconds).toBe("55");

    // 2 案 A/B 比較
    const planA = BUILTIN_PROGRESS_BENCHMARKS[0].values;
    const planB = BUILTIN_PROGRESS_BENCHMARKS[1].values;
    const diff = compareBenchmarks(planA, planB);
    expect(diff.diffCount).toBe(5);
    expect(diff.items.map((item) => item.label)).toEqual([
      "目標尺",
      "目標承認率",
      "目標本番率",
      "未完了修正上限",
      "既定フィルタ",
    ]);

    // KPI 達成判定
    const met = evaluateBenchmarkAttainment(
      { approvalRatePercent: 95, finalizedRatePercent: 90, unresolvedAnnotationCount: 2 },
      planB,
    );
    expect(met.allMet).toBe(true);
    const unmet = evaluateBenchmarkAttainment(
      { approvalRatePercent: 50, finalizedRatePercent: 40, unresolvedAnnotationCount: 7 },
      planB,
    );
    expect(unmet.allMet).toBe(false);
    expect(unmet.annotationsExcess).toBe(4);
  });

  it("シナリオ3: JSON 基準パック書き出し（0件警告）・安全取り込み（重複3方針）・CSV 数式インジェクション防御", () => {
    const base = loadProgressBenchmarks("proj-empty", createMemoryStorage());
    const emptyPack = exportBenchmarkPackJson(base);
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(JSON.parse(emptyPack.json).schema).toBe(PROGRESS_BENCHMARK_PACK_SCHEMA);
    expect(JSON.parse(emptyPack.json).version).toBe(PROGRESS_BENCHMARK_PACK_VERSION);

    // 不正入力ガード
    expect(importBenchmarkPackJson("{not-json", base, "skip").ok).toBe(false);
    expect(
      importBenchmarkPackJson(
        JSON.stringify({ schema: "unknown", version: 1, presets: [] }),
        base,
        "skip",
      ).ok,
    ).toBe(false);

    // 正常パック作成 + 重複 3 方針 + 既定プロフィール保護 + 内部ID/パス除去
    const packJson = JSON.stringify({
      schema: PROGRESS_BENCHMARK_PACK_SCHEMA,
      version: PROGRESS_BENCHMARK_PACK_VERSION,
      exportedAt: "2026-12-23T00:00:00.000Z",
      presets: [
        {
          name: "15秒 CM・広告",
          memo: "既定と同名でも上書きさせない",
          favorite: true,
          values: {
            targetDurationSeconds: "20",
            targetApprovalPercent: 50,
            targetFinalizedPercent: 50,
            maxOpenAnnotations: 9,
            defaultFilterMode: "draft",
          },
        },
        {
          name: "自社SNS標準 cut_leak01",
          memo: "基準 /Users/dev/file.json",
          favorite: true,
          values: {
            targetDurationSeconds: "45",
            targetApprovalPercent: 85,
            targetFinalizedPercent: 80,
            maxOpenAnnotations: 2,
            defaultFilterMode: "has_risk",
          },
        },
      ],
    });

    const skippedRes = importBenchmarkPackJson(packJson, base, "skip");
    expect(skippedRes.ok).toBe(true);
    expect(skippedRes.imported).toBe(1);
    expect(skippedRes.skipped).toBe(1);
    const added = skippedRes.presets.find((p) => !p.builtin);
    expect(added?.name).toBe("自社SNS標準");
    expect(hasInternalOrPathLeak(added?.memo ?? "")).toBe(false);

    // overwrite でも既定プロフィールは上書きされず別名追加される
    const overwriteRes = importBenchmarkPackJson(packJson, skippedRes.presets, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(1);
    expect(overwriteRes.renamed).toBe(1);
    expect(
      overwriteRes.presets.find((p) => p.id === BUILTIN_PROGRESS_BENCHMARKS[0].id)?.values
        .targetDurationSeconds,
    ).toBe("15");

    const renameRes = importBenchmarkPackJson(packJson, skippedRes.presets, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(2);

    // CSV 数式インジェクション防御
    expect(sanitizeCsvFormulaCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvFormulaCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(sanitizeCsvFormulaCell("-1+2")).toBe("'-1+2");
    expect(sanitizeCsvFormulaCell("@IMPORTXML()")).toBe("'@IMPORTXML()");

    const formulaCut = createStoryboardCut({
      cutId: "cut_formula",
      cutCode: "C-900",
      title: '=HYPERLINK("https://example.com","click")',
      durationMs: 2000,
      dialogue: "+1234",
    });
    const report = computeProductionProgressReport({
      cuts: [formulaCut],
      annotations: [],
      fps: 30,
    });
    const rawCsv = exportProductionProgressToCsv(report);
    const safeCsv = neutralizeCsvForExport(rawCsv);
    expect(safeCsv).toContain('"\'=HYPERLINK(""https://example.com"",""click"")"');
    expect(safeCsv).toContain("'+1234");
  });

  it("シナリオ4: SSR 安全性・重複ラベル 0（閉時）・トークン衛生監査", () => {
    const markup = renderToStaticMarkup(
      createElement(ProductionProgressDashboardPanel, {
        projectId: "ssr-1096",
        cuts: createDefaultStoryboardCuts(),
        annotations: [],
        fps: 30,
        onJumpToCutEditor: () => {},
        onJumpToCutReview: () => {},
      }),
    );
    expect(markup).toContain("progress-preset-ops-bar");
    expect(markup).toContain("progress-approval-goal-badge");
    expect(markup).not.toContain("重複時の扱い");
    expect(markup).not.toContain("NaN");

    const panelPath = resolve(
      process.cwd(),
      "src/features/storyboard/ProductionProgressDashboardPanel.tsx",
    );
    const source = readFileSync(panelPath, "utf8");
    expect(source).not.toContain("--text-muted");
    expect(source).not.toContain("--tone-red-");
    expect(source).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(source).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(source).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect((source.match(/重複時の扱い/g) ?? []).length).toBe(1);
    expect(source).toContain("neutralizeCsvForExport");
    expect(source).toContain("\\uFEFF");
  });
});
