import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyFlashbackStoryTimelineDemo,
  bibleVersionActions,
  getScopedStoryEvents,
  getScopedTemporalFacts,
  getStoryTimelineState,
  getWorldBibleState,
  isEntryVisibleInContext,
  shotCastingActions,
  storyTimelineActions,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
} from "../features/bible";
import {
  CSV_UTF8_BOM,
  escapeCsvCell,
  exportStoryTimelineCsv,
  exportStoryTimelineJson,
  exportStoryTimelineMarkdown,
  filterStoryTimeline,
  formatStoryTimelineImportSummary,
  planStoryTimelineImport,
  STORY_TIMELINE_PACK_FORMAT,
} from "../features/bible/storyTimelineExport";

const PANEL_PATH = resolve(__dirname, "../features/bible/StoryTimelinePanel.tsx");

const DEMO_CONTEXT: WorldBibleContext = {
  projectId: "proj_timeline_858",
  projectTitle: "第1話 年表検証",
  seriesId: "series_timeline_858",
  seriesTitle: "検証シリーズ",
  sharedScopeId: "scope_timeline_858",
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
  applyFlashbackStoryTimelineDemo(DEMO_CONTEXT);
  const st = getStoryTimelineState();
  const visibleEntries = getWorldBibleState().entries.filter((e) =>
    isEntryVisibleInContext(e, DEMO_CONTEXT),
  );
  const entryLookup = new Map(visibleEntries.map((e) => [e.entryId, e]));
  const events = getScopedStoryEvents(st.document, st.scopeKey);
  const facts = getScopedTemporalFacts(st.document, st.scopeKey);
  return { visibleEntries, entryLookup, events, facts };
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

afterEach(() => {
  storyTimelineActions.resetAllForTests();
  bibleVersionActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("年表・時系列の検索・種別絞り込み・Undo/Redo・3形式書出共有 (Issue #858)", () => {
  it("シナリオ 1: 出来事＆有効期間付き状態のキーワード・種別 AND 絞り込みと 0 件ハンドリング・解除が機能する", () => {
    const { events, facts, entryLookup } = seedDemo();
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(facts.length).toBeGreaterThanOrEqual(2);

    const full = filterStoryTimeline({
      events,
      facts,
      entryLookup,
      filter: { query: "  ", eventCategory: "all", factKind: "all" },
    });
    expect(full.isFiltering).toBe(false);
    expect(full.filteredEvents).toHaveLength(events.length);
    expect(full.filteredFacts).toHaveLength(facts.length);

    const firstEvent = events[0];
    if (!firstEvent) throw new Error("expected event");
    const narrowed = filterStoryTimeline({
      events,
      facts,
      entryLookup,
      filter: {
        query: firstEvent.title.slice(0, 3).toUpperCase(),
        eventCategory: firstEvent.category,
        factKind: "all",
      },
    });
    expect(narrowed.isFiltering).toBe(true);
    expect(narrowed.filteredEvents.length).toBeGreaterThanOrEqual(1);
    expect(narrowed.filteredEvents.every((e) => e.category === firstEvent.category)).toBe(true);

    const zero = filterStoryTimeline({
      events,
      facts,
      entryLookup,
      filter: {
        query: "絶対に一致しない文字列XYZ",
        eventCategory: "encounter",
        factKind: "knowledge",
      },
    });
    expect(zero.filteredEvents).toHaveLength(0);
    expect(zero.filteredFacts).toHaveLength(0);
  });

  it("シナリオ 2: 出来事の追加・入替・削除、状態の追加・削除が Undo/Redo で復元される", () => {
    const { visibleEntries, events } = seedDemo();
    const initialCount = events.length;
    const pastBefore = getStoryTimelineState().past.length;

    const added = storyTimelineActions.upsertEvent({
      title: "追加テスト出来事",
      dateLabel: "第2年 春",
      category: "milestone",
      summary: "節目",
    });
    if (!added) throw new Error("failed to add event");
    expect(getStoryTimelineState().past.length).toBe(pastBefore + 1);

    storyTimelineActions.reorderEvent(added.eventId, 0);
    expect(
      getScopedStoryEvents(getStoryTimelineState().document, getStoryTimelineState().scopeKey)[0]
        ?.eventId,
    ).toBe(added.eventId);

    const fact = storyTimelineActions.upsertFact({
      subjectEntryId: visibleEntries[0]?.entryId ?? "",
      factKind: "knowledge",
      label: "追加テスト知識",
      startEventId: added.eventId,
    });
    if (!fact) throw new Error("failed to add fact");

    storyTimelineActions.removeFact(fact.factId);
    expect(storyTimelineActions.undo()).toBe(true);
    expect(
      getScopedTemporalFacts(
        getStoryTimelineState().document,
        getStoryTimelineState().scopeKey,
      ).some((f) => f.factId === fact.factId),
    ).toBe(true);

    expect(storyTimelineActions.undo()).toBe(true);
    expect(storyTimelineActions.undo()).toBe(true);
    expect(storyTimelineActions.undo()).toBe(true);
    expect(
      getScopedStoryEvents(getStoryTimelineState().document, getStoryTimelineState().scopeKey)
        .length,
    ).toBe(initialCount);

    expect(storyTimelineActions.redo()).toBe(true);
    expect(
      getScopedStoryEvents(getStoryTimelineState().document, getStoryTimelineState().scopeKey)
        .length,
    ).toBe(initialCount + 1);
  });

  it("シナリオ 3: Markdown / CSV / JSON 3 形式すべてで内部 ID 非露出・CSV BOM・数式注入対策が効いている", () => {
    const { visibleEntries } = seedDemo();
    storyTimelineActions.upsertEvent({
      title: '=CMD|"a,b"',
      dateLabel: "+10",
      category: "milestone",
      summary: "@summary",
    });
    storyTimelineActions.upsertFact({
      subjectEntryId: visibleEntries[0]?.entryId ?? "",
      factKind: "knowledge",
      label: "-risk",
    });

    const st = getStoryTimelineState();
    const entryLookup = new Map(visibleEntries.map((e) => [e.entryId, e]));
    const events = getScopedStoryEvents(st.document, st.scopeKey);
    const facts = getScopedTemporalFacts(st.document, st.scopeKey);

    const md = exportStoryTimelineMarkdown({ events, facts, entryLookup });
    const csv = exportStoryTimelineCsv({ events, facts, entryLookup });
    const json = exportStoryTimelineJson({
      events,
      facts,
      entryLookup,
      nowIso: "2026-12-23T06:45:00.000Z",
    });

    expect(md).toContain("## 出来事一覧");
    expect(md).toContain("## 有効期間付き状態・知識履歴");
    expect(md).toContain('\\|"a,b"');

    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeCsvCell("+1")).toBe("'+1");
    expect(escapeCsvCell("-2")).toBe("'-2");
    expect(escapeCsvCell("@hack")).toBe("'@hack");
    expect(escapeCsvCell("\tab")).toBe('"\'\tab"');
    expect(escapeCsvCell("\rab")).toBe('"\'\rab"');
    expect(csv).toContain('"\'=CMD|""a,b"""');

    for (const payload of [md, csv, json]) {
      expect(payload).not.toMatch(/\bevt_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bfact_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bwb_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bcut_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bscene_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\brev_[a-z0-9_]+\b/i);
    }
  });

  it("シナリオ 4: JSON 取り込みで重複 3 方針・列挙検証・制御文字除去・未登録集計・破損防御が機能する", () => {
    const { visibleEntries, entryLookup, events, facts } = seedDemo();
    const firstEvent = events[0];
    const firstFact = facts[0];
    const firstEntry = visibleEntries.find((e) => e.entryId === firstFact?.subjectEntryId);
    if (!firstEvent || !firstFact || !firstEntry) throw new Error("expected demo records");

    // Empty / broken / wrong format
    expect(
      planStoryTimelineImport({
        rawJson: "  ",
        visibleEntries,
        existingEvents: events,
        existingFacts: facts,
        policy: "skip",
      }).ok,
    ).toBe(false);
    expect(
      planStoryTimelineImport({
        rawJson: "{bad",
        visibleEntries,
        existingEvents: events,
        existingFacts: facts,
        policy: "skip",
      }).ok,
    ).toBe(false);
    expect(
      planStoryTimelineImport({
        rawJson: JSON.stringify({ format: "other", version: 1 }),
        visibleEntries,
        existingEvents: events,
        existingFacts: facts,
        policy: "skip",
      }).ok,
    ).toBe(false);

    const rawPack = JSON.stringify({
      format: STORY_TIMELINE_PACK_FORMAT,
      version: 1,
      exportedAtIso: "2026-12-23T06:45:00.000Z",
      events: [
        {
          title: firstEvent.title,
          dateLabel: "改訂時期",
          category: "invalid_category",
          summary: "改訂\u0007要約",
          involvedTitles: ["未登録のキャラクター"],
        },
        {
          title: "完全新規の出来事",
          dateLabel: "第3年 夏",
          category: "encounter",
          summary: "新章の幕開け",
          involvedTitles: [firstEntry.title],
        },
      ],
      facts: [
        {
          subjectTitle: firstEntry.title,
          factKind: "invalid_kind",
          label: firstFact.label,
          detail: "上書きメモ",
          startEventTitle: "完全新規の出来事",
        },
        {
          subjectTitle: "未登録の対象者",
          factKind: "knowledge",
          label: "無視される知識",
        },
      ],
    });

    const skipPlan = planStoryTimelineImport({
      rawJson: rawPack,
      visibleEntries,
      existingEvents: events,
      existingFacts: facts,
      policy: "skip",
    });
    expect(skipPlan.ok).toBe(true);
    if (skipPlan.ok) {
      expect(skipPlan.stats.skippedEvents).toBe(1);
      expect(skipPlan.stats.addedEvents).toBe(1);
      expect(skipPlan.stats.skippedFacts).toBe(1);
      expect(skipPlan.stats.correctedCount).toBeGreaterThanOrEqual(2);
      expect(skipPlan.stats.unknownNames).toContain("未登録のキャラクター");
      expect(skipPlan.stats.unknownNames).toContain("未登録の対象者");
    }

    const addOnlyPlan = planStoryTimelineImport({
      rawJson: rawPack,
      visibleEntries,
      existingEvents: events,
      existingFacts: facts,
      policy: "add_only",
    });
    expect(addOnlyPlan.ok).toBe(true);
    if (addOnlyPlan.ok) {
      expect(addOnlyPlan.stats.updatedEvents).toBe(0);
      expect(addOnlyPlan.stats.updatedFacts).toBe(0);
      expect(addOnlyPlan.stats.addedEvents).toBe(1);
    }

    const overwritePlan = planStoryTimelineImport({
      rawJson: rawPack,
      visibleEntries,
      existingEvents: events,
      existingFacts: facts,
      policy: "overwrite",
    });
    expect(overwritePlan.ok).toBe(true);
    if (overwritePlan.ok) {
      expect(overwritePlan.stats.updatedEvents).toBe(1);
      expect(overwritePlan.stats.addedEvents).toBe(1);
      expect(overwritePlan.stats.updatedFacts).toBe(1);
      expect(overwritePlan.eventsToUpsert[0]?.category).toBe("milestone");
      expect(overwritePlan.eventsToUpsert[0]?.summary).toBe("改訂要約");
      expect(overwritePlan.factsToUpsert[0]?.factKind).toBe("condition");
      expect(formatStoryTimelineImportSummary(overwritePlan.stats)).toContain("上書き 2件");
    }

    // Export -> import round-trip
    const roundTrip = planStoryTimelineImport({
      rawJson: exportStoryTimelineJson({ events, facts, entryLookup }),
      visibleEntries,
      existingEvents: events,
      existingFacts: facts,
      policy: "skip",
    });
    expect(roundTrip.ok).toBe(true);
    if (roundTrip.ok) {
      expect(roundTrip.stats.addedEvents).toBe(0);
      expect(roundTrip.stats.addedFacts).toBe(0);
      expect(roundTrip.stats.unknownNames).toHaveLength(0);
    }
  });

  it("シナリオ 5: 極小文字・薄い無効ボタン・固定パレット色ゼロ＆SSR で新UI要素が出力され内部IDが漏れない", () => {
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
        initialTab: "timeline",
      }),
    );

    expect(html).toContain('data-testid="story-timeline-undo-btn"');
    expect(html).toContain('data-testid="story-timeline-redo-btn"');
    expect(html).toContain('data-testid="story-timeline-exchange-toggle-btn"');
    expect(html).toContain('data-testid="story-timeline-filter-bar"');
    expect(html).toContain('data-testid="story-timeline-search-input"');
    expect(html).toContain('data-testid="story-timeline-event-category-filter"');
    expect(html).toContain('data-testid="story-timeline-fact-kind-filter"');
    expect(html).toContain('data-testid="story-timeline-filter-count"');

    const visibleText = stripTags(html);
    expect(visibleText).not.toMatch(/\bevt_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bfact_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bwb_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bcut_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bscene_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\brev_[a-z0-9_]+\b/i);
  });
});
