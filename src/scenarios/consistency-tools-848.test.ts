import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyStoryConsistencyBenchmarkDemo,
  bibleVersionActions,
  getBibleVersionState,
  getShotCastingState,
  getStoryConsistencyState,
  getStoryTimelineState,
  getWorldBibleState,
  isEntryVisibleInContext,
  runStoryConsistencyCheck,
  shotCastingActions,
  storyConsistencyActions,
  storyTimelineActions,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
} from "../features/bible";
import {
  CONSISTENCY_PACK_FORMAT,
  CSV_UTF8_BOM,
  escapeCsvCell,
  exportConsistencyCsv,
  exportConsistencyJson,
  exportConsistencyMarkdown,
  filterConsistencyFindings,
  formatConsistencyImportSummary,
  planConsistencyDecisionImport,
} from "../features/bible/storyConsistencyExport";

const PANEL_PATH = resolve(__dirname, "../features/bible/StoryConsistencyPanel.tsx");

const DEMO_CONTEXT: WorldBibleContext = {
  projectId: "proj_consistency_848",
  projectTitle: "第1話 整合性検査テスト",
  seriesId: "series_consistency_848",
  seriesTitle: "検証シリーズ",
  sharedScopeId: "scope_consistency_848",
  episodeId: "ep_01",
  episodeTitle: "第1話",
  episodeNumber: 1,
};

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
      map.set(key, String(value));
    },
  };
}

function seedDemo() {
  const storage = createMemoryStorage();
  vi.stubGlobal("localStorage", storage);
  applyStoryConsistencyBenchmarkDemo(DEMO_CONTEXT);
  const visibleEntries = getWorldBibleState().entries.filter((e) =>
    isEntryVisibleInContext(e, DEMO_CONTEXT),
  );
  const state = getStoryConsistencyState();
  const result = runStoryConsistencyCheck({
    document: state.document,
    scopeKey: state.scopeKey,
    context: DEMO_CONTEXT,
    visibleEntries,
    castingDoc: getShotCastingState().document,
    versionDoc: getBibleVersionState().document,
    timelineDoc: getStoryTimelineState().document,
    timelineCuts: [],
  });
  return { state, result };
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

afterEach(() => {
  storyConsistencyActions.resetAllForTests();
  storyTimelineActions.resetAllForTests();
  bibleVersionActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("整合性検査の検索・対応状況絞り込み・判断Undo/Redo・3形式レポート共有 (Issue #848)", () => {
  it("シナリオ 1: キーワード・対応状況・種別・観点の AND 絞り込みと 0 件表示・解除が機能する", () => {
    const { result } = seedDemo();
    expect(result.allFindings.length).toBeGreaterThanOrEqual(4);

    const allRes = filterConsistencyFindings(result.allFindings, {
      kindFilter: "all",
      categoryFilter: "all",
      dispositionFilter: "all",
      query: "   ",
    });
    expect(allRes.isFiltering).toBe(false);
    expect(allRes.filteredCount).toBe(result.allFindings.length);

    const target = result.allFindings.find((f) => f.disposition === "open");
    if (!target) throw new Error("expected at least one open finding");

    const narrow = filterConsistencyFindings(result.allFindings, {
      kindFilter: target.kind,
      categoryFilter: target.category,
      dispositionFilter: "open",
      query: target.evidence.cutTitle.slice(0, 3).toUpperCase(),
    });
    expect(narrow.isFiltering).toBe(true);
    expect(narrow.filteredCount).toBeGreaterThanOrEqual(1);
    expect(narrow.filtered.every((f) => f.category === target.category)).toBe(true);

    const excluded = filterConsistencyFindings(result.allFindings, {
      kindFilter: "all",
      categoryFilter: "all",
      dispositionFilter: "intentional_exception",
      query: "",
    });
    expect(excluded.filtered.every((f) => f.disposition === "intentional_exception")).toBe(true);

    const zero = filterConsistencyFindings(result.allFindings, {
      kindFilter: "all",
      categoryFilter: "all",
      dispositionFilter: "deferred",
      query: "絶対に一致しないキーワードXYZ",
    });
    expect(zero.filteredCount).toBe(0);
  });

  it("シナリオ 2: 監督判断（意図的例外・保留・確認済み）の Undo/Redo が直前状態へ安全復元される", () => {
    const { result } = seedDemo();
    const target = result.allFindings.find((f) => f.disposition === "open");
    if (!target) throw new Error("expected open finding");

    const pastBefore = getStoryConsistencyState().past.length;
    storyConsistencyActions.setFindingDecision({
      findingKey: target.findingKey,
      status: "deferred",
      note: "脚本会議で確認予定",
    });
    expect(getStoryConsistencyState().past.length).toBe(pastBefore + 1);

    storyConsistencyActions.registerIntentionalException({
      findingKey: target.findingKey,
      cutTitle: target.evidence.cutTitle,
      category: target.category,
      reason: "回想演出の意図的表現",
    });
    expect(getStoryConsistencyState().past.length).toBe(pastBefore + 2);

    expect(storyConsistencyActions.undo()).toBe(true);
    const afterFirstUndo = runStoryConsistencyCheck({
      document: getStoryConsistencyState().document,
      scopeKey: getStoryConsistencyState().scopeKey,
      context: DEMO_CONTEXT,
      visibleEntries: getWorldBibleState().entries.filter((e) =>
        isEntryVisibleInContext(e, DEMO_CONTEXT),
      ),
      castingDoc: getShotCastingState().document,
      versionDoc: getBibleVersionState().document,
      timelineDoc: getStoryTimelineState().document,
      timelineCuts: [],
    });
    expect(
      afterFirstUndo.allFindings.find((f) => f.findingKey === target.findingKey)?.disposition,
    ).toBe("deferred");

    expect(storyConsistencyActions.undo()).toBe(true);
    expect(storyConsistencyActions.redo()).toBe(true);
    expect(storyConsistencyActions.redo()).toBe(true);
    const afterRedo = runStoryConsistencyCheck({
      document: getStoryConsistencyState().document,
      scopeKey: getStoryConsistencyState().scopeKey,
      context: DEMO_CONTEXT,
      visibleEntries: getWorldBibleState().entries.filter((e) =>
        isEntryVisibleInContext(e, DEMO_CONTEXT),
      ),
      castingDoc: getShotCastingState().document,
      versionDoc: getBibleVersionState().document,
      timelineDoc: getStoryTimelineState().document,
      timelineCuts: [],
    });
    expect(afterRedo.allFindings.find((f) => f.findingKey === target.findingKey)?.disposition).toBe(
      "intentional_exception",
    );
  });

  it("シナリオ 3: Markdown / CSV / JSON 3 形式すべてで内部 ID 非露出・CSV BOM・数式注入対策が効いている", () => {
    const { result } = seedDemo();
    const target = result.allFindings.find((f) => f.disposition === "open");
    if (!target) throw new Error("expected open finding");

    storyConsistencyActions.setFindingDecision({
      findingKey: target.findingKey,
      status: "deferred",
      note: '=CMD|"a,b"\t@risk',
    });
    const updated = runStoryConsistencyCheck({
      document: getStoryConsistencyState().document,
      scopeKey: getStoryConsistencyState().scopeKey,
      context: DEMO_CONTEXT,
      visibleEntries: getWorldBibleState().entries.filter((e) =>
        isEntryVisibleInContext(e, DEMO_CONTEXT),
      ),
      castingDoc: getShotCastingState().document,
      versionDoc: getBibleVersionState().document,
      timelineDoc: getStoryTimelineState().document,
      timelineCuts: [],
    });

    const md = exportConsistencyMarkdown(updated.allFindings);
    const csv = exportConsistencyCsv(updated.allFindings);
    const json = exportConsistencyJson(updated.allFindings, "2026-12-23T06:30:00.000Z");

    expect(md).toContain("## 指摘・判断一覧");
    expect(md).toContain('\\|"a,b"');

    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeCsvCell("+10")).toBe("'+10");
    expect(escapeCsvCell("-5")).toBe("'-5");
    expect(escapeCsvCell("@evil")).toBe("'@evil");
    expect(escapeCsvCell("\tab")).toBe('"\'\tab"');
    expect(escapeCsvCell("\rab")).toBe('"\'\rab"');
    expect(csv).toContain('"\'=CMD|""a,b""@risk"');

    for (const payload of [md, csv, json]) {
      expect(payload).not.toMatch(/\bwb_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bcut_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bscene_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\brev_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bevt_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bdraft_[a-z0-9_]+\b/i);
    }
  });

  it("シナリオ 4: JSON 判断引継ぎで重複 3 方針・shot_casting_508 保護・列挙検証・制御文字除去・未該当集計・破損防御が機能する", () => {
    const { result } = seedDemo();
    const openFinding = result.allFindings.find((f) => f.disposition === "open");
    const castingProtected = result.allFindings.find(
      (f) => f.exceptionSource === "shot_casting_508",
    );
    if (!openFinding) throw new Error("expected open finding");

    // Pre-mark openFinding as deferred to verify skip vs overwrite vs open_only
    storyConsistencyActions.setFindingDecision({
      findingKey: openFinding.findingKey,
      status: "deferred",
      note: "既存判断",
    });
    const refreshed = runStoryConsistencyCheck({
      document: getStoryConsistencyState().document,
      scopeKey: getStoryConsistencyState().scopeKey,
      context: DEMO_CONTEXT,
      visibleEntries: getWorldBibleState().entries.filter((e) =>
        isEntryVisibleInContext(e, DEMO_CONTEXT),
      ),
      castingDoc: getShotCastingState().document,
      versionDoc: getBibleVersionState().document,
      timelineDoc: getStoryTimelineState().document,
      timelineCuts: [],
    });

    // Empty / malformed / wrong format
    expect(
      planConsistencyDecisionImport({
        rawJson: "  ",
        allFindings: refreshed.allFindings,
        policy: "skip",
      }).ok,
    ).toBe(false);
    expect(
      planConsistencyDecisionImport({
        rawJson: "{bad",
        allFindings: refreshed.allFindings,
        policy: "skip",
      }).ok,
    ).toBe(false);
    expect(
      planConsistencyDecisionImport({
        rawJson: JSON.stringify({ format: "wrong", version: 1, items: [] }),
        allFindings: refreshed.allFindings,
        policy: "skip",
      }).ok,
    ).toBe(false);

    const items: Array<Record<string, unknown>> = [
      {
        category: openFinding.category,
        titleJa: openFinding.titleJa,
        cutTitle: openFinding.evidence.cutTitle,
        disposition: "intentional_exception",
        exceptionReason: "",
        decisionNote: "メモ\u0007",
      },
      {
        category: "invalid_cat",
        titleJa: "不正カテゴリ",
        cutTitle: "C99",
        disposition: "deferred",
      },
      {
        category: openFinding.category,
        titleJa: "未知のステータス",
        cutTitle: openFinding.evidence.cutTitle,
        disposition: "unknown_status",
      },
      {
        category: "season_mismatch",
        titleJa: "存在しない指摘見出し",
        cutTitle: "C999 幻のカット",
        disposition: "deferred",
      },
    ];
    if (castingProtected) {
      items.push({
        category: castingProtected.category,
        titleJa: castingProtected.titleJa,
        cutTitle: castingProtected.evidence.cutTitle,
        disposition: "deferred",
        decisionNote: "上書き試行",
      });
    }

    const rawPack = JSON.stringify({
      format: CONSISTENCY_PACK_FORMAT,
      version: 1,
      exportedAtIso: "2026-12-23T06:30:00.000Z",
      items,
    });

    const skipPlan = planConsistencyDecisionImport({
      rawJson: rawPack,
      allFindings: refreshed.allFindings,
      policy: "skip",
    });
    expect(skipPlan.ok).toBe(true);
    if (skipPlan.ok) {
      expect(skipPlan.stats.appliedCount).toBe(0);
      expect(skipPlan.stats.overwrittenCount).toBe(0);
      expect(skipPlan.stats.skippedCount).toBeGreaterThanOrEqual(1);
      expect(skipPlan.stats.unmatchedCount).toBe(1);
      expect(skipPlan.stats.correctedCount).toBeGreaterThanOrEqual(3);
      if (castingProtected) {
        expect(skipPlan.stats.protectedCastingCount).toBe(1);
      }
    }

    const openOnlyPlan = planConsistencyDecisionImport({
      rawJson: rawPack,
      allFindings: refreshed.allFindings,
      policy: "open_only",
    });
    expect(openOnlyPlan.ok).toBe(true);
    if (openOnlyPlan.ok) {
      expect(openOnlyPlan.stats.overwrittenCount).toBe(0);
    }

    const overwritePlan = planConsistencyDecisionImport({
      rawJson: rawPack,
      allFindings: refreshed.allFindings,
      policy: "overwrite",
    });
    expect(overwritePlan.ok).toBe(true);
    if (overwritePlan.ok) {
      expect(overwritePlan.stats.overwrittenCount).toBe(1);
      const firstAction = overwritePlan.actions[0];
      expect(firstAction?.type).toBe("set_exception");
      if (firstAction?.type === "set_exception") {
        expect(firstAction.reason).toBe("共有判断ファイルから意図的例外として引継ぎ");
      }
      if (castingProtected) {
        expect(overwritePlan.stats.protectedCastingCount).toBe(1);
      }
      const summary = formatConsistencyImportSummary(overwritePlan.stats);
      expect(summary).toContain("上書き 1件");
      expect(summary).toContain("存在しない指摘見出し");
    }

    // Export -> import round-trip
    const exportedJson = exportConsistencyJson(refreshed.allFindings);
    const roundTrip = planConsistencyDecisionImport({
      rawJson: exportedJson,
      allFindings: refreshed.allFindings,
      policy: "skip",
    });
    expect(roundTrip.ok).toBe(true);
    if (roundTrip.ok) {
      expect(roundTrip.stats.unmatchedCount).toBe(0);
    }
  });

  it("シナリオ 5: 極小 9px バッジ・固定色・薄い無効ボタンゼロ＆SSR で新UI要素が描画され内部 ID が漏れない", () => {
    seedDemo();
    const panelSrc = readFileSync(PANEL_PATH, "utf8");

    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|9\.\d+)px\]/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).not.toMatch(/\btext-white\b/);
    expect(panelSrc).not.toMatch(/\b(?:border|bg|text)-(?:emerald|rose|violet|amber|sky|cyan)-/);
    expect(panelSrc).not.toMatch(/hover:brightness-/);

    const html = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: DEMO_CONTEXT,
        initialTab: "consistency",
      }),
    );

    expect(html).toContain('data-testid="consistency-undo-btn"');
    expect(html).toContain('data-testid="consistency-redo-btn"');
    expect(html).toContain('data-testid="consistency-exchange-toggle-btn"');
    expect(html).toContain('data-testid="consistency-search-bar"');
    expect(html).toContain('data-testid="consistency-search-input"');
    expect(html).toContain('data-testid="consistency-disposition-filter"');
    expect(html).toContain('data-testid="consistency-filter-count"');

    const visibleText = stripTags(html);
    expect(visibleText).not.toMatch(/\bwb_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bcut_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bscene_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\brev_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bevt_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bdraft_[a-z0-9_]+\b/i);
  });
});
