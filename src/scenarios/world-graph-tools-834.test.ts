import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bibleVersionActions,
  getShotCastingState,
  getWorldBibleState,
  getWorldGraphMapState,
  isEntryVisibleInContext,
  resolveWorldGraphView,
  shotCastingActions,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
  worldGraphMapActions,
} from "../features/bible";
import {
  CSV_UTF8_BOM,
  escapeCsvCell,
  exportWorldGraphCsv,
  exportWorldGraphJson,
  exportWorldGraphMarkdown,
  filterWorldGraphView,
  formatWorldGraphImportSummary,
  planWorldGraphPackImport,
  WORLD_GRAPH_MAX_COORD,
  WORLD_GRAPH_MIN_X,
  WORLD_GRAPH_MIN_Y,
  WORLD_GRAPH_PACK_FORMAT,
} from "../features/bible/worldGraphExport";

const PANEL_PATH = resolve(__dirname, "../features/bible/WorldGraphPanel.tsx");

const STORY_CONTEXT: WorldBibleContext = {
  projectId: "proj_graph_834",
  projectTitle: "第1話 テスト検証",
  seriesId: "series_graph_834",
  seriesTitle: "検証シリーズ",
  sharedScopeId: "scope_graph_834",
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

function seedScenarioEntries() {
  const storage = createMemoryStorage();
  vi.stubGlobal("localStorage", storage);
  worldBibleActions.syncContext(STORY_CONTEXT, { seedIfEmpty: false });
  shotCastingActions.syncContext(STORY_CONTEXT);
  worldGraphMapActions.syncContext(STORY_CONTEXT);

  const aoi = worldBibleActions.addEntry({
    kind: "character",
    title: "主人公 アオイ",
    summary: "港湾警備隊の巡察官",
  });
  const ren = worldBibleActions.addEntry({
    kind: "character",
    title: "情報屋 レン",
    summary: "旧港を知る連絡役",
  });
  const org = worldBibleActions.addEntry({
    kind: "organization",
    title: "港湾警備隊",
    summary: "夜間の密輸を取り締まる部隊",
  });
  const rule = worldBibleActions.addEntry({
    kind: "world_rule",
    title: "夜間航行禁止条約",
    summary: "無許可の夜間出港を禁じる",
  });

  const aff = worldGraphMapActions.upsertAffiliation({
    memberEntryId: aoi.entryId,
    groupEntryId: org.entryId,
    roleLabel: "若手巡察官",
    evidenceEntryId: rule.entryId,
    evidenceNote: "第4条に基づく配属",
  });
  const rel1 = worldGraphMapActions.upsertRelation({
    sourceEntryId: aoi.entryId,
    targetEntryId: ren.entryId,
    label: "夜間条約をめぐり対立",
    direction: "directed",
    category: "rivalry",
    evidenceEntryId: rule.entryId,
    evidenceNote: "条約違反の捜査",
  });
  const rel2 = worldGraphMapActions.upsertRelation({
    sourceEntryId: org.entryId,
    targetEntryId: aoi.entryId,
    label: "巡回を指示",
    direction: "directed",
    category: "command",
    evidenceEntryId: null,
    evidenceNote: "通常任務",
  });

  return { aoi, ren, org, rule, aff, rel1, rel2 };
}

function getCurrentView() {
  const visibleEntries = getWorldBibleState().entries.filter((e) =>
    isEntryVisibleInContext(e, STORY_CONTEXT),
  );
  const view = resolveWorldGraphView({
    document: getWorldGraphMapState().document,
    visibleEntries,
    enabledKinds: getWorldGraphMapState().enabledKinds,
    castingDocument: getShotCastingState().document,
    context: STORY_CONTEXT,
  });
  return { visibleEntries, view };
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

afterEach(() => {
  worldGraphMapActions.resetAllForTests();
  bibleVersionActions.resetAllForTests();
  shotCastingActions.resetAllForTests();
  worldBibleActions.resetAllForTests();
  vi.restoreAllMocks();
});

describe("人物・組織相関図の検索・絞り込み・Undo/Redo・3形式書出共有 (Issue #834)", () => {
  it("シナリオ 1: キーワード・関係種別・根拠有無の AND 絞り込みと 0 件ハンドリング・解除が正しく動作する", () => {
    const { aoi, ren, org, rel1, rel2 } = seedScenarioEntries();
    if (!rel1 || !rel2) throw new Error("relations must be created");
    const { view } = getCurrentView();

    const full = filterWorldGraphView(view, {
      query: "   ",
      category: "all",
      evidenceOnly: false,
    });
    expect(full.isFiltering).toBe(false);
    expect(full.matchedNodesCount).toBe(view.nodes.length);
    expect(full.matchedEdgesCount).toBe(2);

    const rivalryOnly = filterWorldGraphView(view, {
      query: "条約",
      category: "rivalry",
      evidenceOnly: true,
    });
    expect(rivalryOnly.isFiltering).toBe(true);
    expect(rivalryOnly.matchedEdgesCount).toBe(1);
    expect(rivalryOnly.matchedRelationIds.has(rel1.relationId)).toBe(true);
    expect(rivalryOnly.matchedRelationIds.has(rel2.relationId)).toBe(false);
    expect(rivalryOnly.matchedNodeIds.has(aoi.entryId)).toBe(true);
    expect(rivalryOnly.matchedNodeIds.has(ren.entryId)).toBe(true);
    expect(rivalryOnly.matchedNodeIds.has(org.entryId)).toBe(false);

    const zeroMatch = filterWorldGraphView(view, {
      query: "存在しない人物名",
      category: "command",
      evidenceOnly: true,
    });
    expect(zeroMatch.matchedEdgesCount).toBe(0);
    expect(zeroMatch.matchedNodesCount).toBe(0);
  });

  it("シナリオ 2: 関係・所属・移動・自動整列の Undo/Redo が動作し、0px ドラッグ抑止ガードがパネルに存在する", () => {
    const { aoi, rel1 } = seedScenarioEntries();
    if (!rel1) throw new Error("rel1 must exist");

    const initialPastLen = getWorldGraphMapState().past.length;
    worldGraphMapActions.reverseRelation(rel1.relationId);
    worldGraphMapActions.moveNode(aoi.entryId, { x: 260, y: 180 });
    worldGraphMapActions.autoLayoutNodes(getCurrentView().visibleEntries);
    expect(getWorldGraphMapState().past.length).toBe(initialPastLen + 3);

    expect(worldGraphMapActions.undo()).toBe(true);
    expect(getWorldGraphMapState().document.nodePositions[aoi.entryId]).toEqual({
      x: 260,
      y: 180,
    });
    expect(worldGraphMapActions.undo()).toBe(true);
    expect(worldGraphMapActions.undo()).toBe(true);
    const restored = getWorldGraphMapState().document.relations.find(
      (r) => r.relationId === rel1.relationId,
    );
    expect(restored?.sourceEntryId).toBe(aoi.entryId);

    expect(worldGraphMapActions.redo()).toBe(true);
    const reReversed = getWorldGraphMapState().document.relations.find(
      (r) => r.relationId === rel1.relationId,
    );
    expect(reReversed?.targetEntryId).toBe(aoi.entryId);

    const panelSrc = readFileSync(PANEL_PATH, "utf8");
    expect(panelSrc).toContain("movedX !== startPos.x || movedY !== startPos.y");
  });

  it("シナリオ 3: Markdown / CSV / JSON 3 形式すべてに内部 ID が含まれず、CSV は BOM・エスケープ・数式注入対策が効いている", () => {
    const { aoi, ren } = seedScenarioEntries();
    worldGraphMapActions.upsertRelation({
      sourceEntryId: aoi.entryId,
      targetEntryId: ren.entryId,
      label: '=CMD|"a,b"',
      direction: "bidirectional",
      category: "trade",
      evidenceNote: "+100\t@risk",
    });

    const { view } = getCurrentView();
    const md = exportWorldGraphMarkdown(view);
    const csv = exportWorldGraphCsv(view);
    const json = exportWorldGraphJson(view, "2026-12-23T06:00:00.000Z");

    expect(md).toContain("## 関係一覧");
    expect(md).toContain("## 所属一覧");
    expect(md).toContain('\\|"a,b"');

    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeCsvCell("+12")).toBe("'+12");
    expect(escapeCsvCell("-5")).toBe("'-5");
    expect(escapeCsvCell("@hack")).toBe("'@hack");
    expect(escapeCsvCell("\tab")).toBe('"\'\tab"');
    expect(escapeCsvCell("\rab")).toBe('"\'\rab"');
    expect(csv).toContain('"\'=CMD|""a,b"""');

    for (const payload of [md, csv, json]) {
      expect(payload).not.toMatch(/\bwb_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\brel_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\baff_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bcut_[a-z0-9_]+\b/i);
      expect(payload).not.toMatch(/\bpin_[a-z0-9_]+\b/i);
    }
  });

  it("シナリオ 4: JSON 取り込みで重複 3 方針・座標クランプ・種別/向き補正・制御文字除去・未登録集計・破損防御が機能する", () => {
    seedScenarioEntries();
    const { visibleEntries, view } = getCurrentView();
    const currentDoc = getWorldGraphMapState().document;

    // Empty / broken / wrong format
    expect(
      planWorldGraphPackImport({
        rawJson: "   ",
        visibleEntries,
        currentDocument: currentDoc,
        policy: "skip",
      }).ok,
    ).toBe(false);
    expect(
      planWorldGraphPackImport({
        rawJson: "{broken",
        visibleEntries,
        currentDocument: currentDoc,
        policy: "skip",
      }).ok,
    ).toBe(false);
    expect(
      planWorldGraphPackImport({
        rawJson: JSON.stringify({ format: "other", version: 1 }),
        visibleEntries,
        currentDocument: currentDoc,
        policy: "skip",
      }).ok,
    ).toBe(false);

    // Valid pack with edge cases
    const edgePack = JSON.stringify({
      format: WORLD_GRAPH_PACK_FORMAT,
      version: 1,
      exportedAtIso: "2026-12-23T06:00:00.000Z",
      nodePositions: [
        { title: "主人公 アオイ", kindLabel: "人物", x: -50, y: 99999 },
        { title: "未登録の商団", kindLabel: "組織", x: 100, y: 120 },
      ],
      affiliations: [
        {
          memberTitle: "主人公 アオイ",
          groupTitle: "港湾警備隊",
          roleLabel: "副隊長\u0007",
          evidenceTitle: null,
          evidenceNote: "昇格",
        },
      ],
      relations: [
        {
          sourceTitle: "主人公 アオイ",
          targetTitle: "情報屋 レン",
          label: "夜間条約をめぐり対立",
          direction: "invalid_dir",
          category: "invalid_cat",
          evidenceTitle: "夜間航行禁止条約",
          evidenceNote: "改訂\u0000メモ",
        },
        {
          sourceTitle: "情報屋 レン",
          targetTitle: "港湾警備隊",
          label: "情報提供",
          direction: "directed",
          category: "trade",
          evidenceTitle: null,
          evidenceNote: "新規関係",
        },
      ],
    });

    const skipPlan = planWorldGraphPackImport({
      rawJson: edgePack,
      visibleEntries,
      currentDocument: currentDoc,
      policy: "skip",
    });
    expect(skipPlan.ok).toBe(true);
    if (!skipPlan.ok) return;
    expect(skipPlan.stats.skippedRelations).toBe(1);
    expect(skipPlan.stats.addedRelations).toBe(1);
    expect(skipPlan.stats.skippedAffiliations).toBe(1);
    expect(skipPlan.positionsToApply[0]?.position).toEqual({
      x: WORLD_GRAPH_MIN_X,
      y: WORLD_GRAPH_MAX_COORD,
    });
    expect(skipPlan.stats.correctedCount).toBeGreaterThanOrEqual(5);
    expect(skipPlan.stats.unknownNames).toContain("未登録の商団");

    const overwritePlan = planWorldGraphPackImport({
      rawJson: edgePack,
      visibleEntries,
      currentDocument: currentDoc,
      policy: "overwrite",
    });
    expect(overwritePlan.ok).toBe(true);
    if (!overwritePlan.ok) return;
    expect(overwritePlan.stats.updatedRelations).toBe(1);
    expect(overwritePlan.stats.addedRelations).toBe(1);
    expect(overwritePlan.stats.updatedAffiliations).toBe(1);
    expect(overwritePlan.relationsToUpsert[0]?.category).toBe("custom");
    expect(overwritePlan.relationsToUpsert[0]?.direction).toBe("directed");
    expect(overwritePlan.relationsToUpsert[0]?.evidenceNote).toBe("改訂メモ");
    expect(formatWorldGraphImportSummary(overwritePlan.stats)).toContain("上書き 2件");
    expect(formatWorldGraphImportSummary(overwritePlan.stats)).toContain("未登録の商団");

    const addOnlyPack = JSON.stringify({
      format: WORLD_GRAPH_PACK_FORMAT,
      version: 1,
      exportedAtIso: "2026-12-23T06:00:00.000Z",
      nodePositions: [],
      affiliations: [],
      relations: [
        {
          sourceTitle: "主人公 アオイ",
          targetTitle: "情報屋 レン",
          label: "別ラベルでも同ペアは追加しない",
          direction: "directed",
          category: "alliance",
          evidenceTitle: null,
          evidenceNote: "",
        },
        {
          sourceTitle: "情報屋 レン",
          targetTitle: "港湾警備隊",
          label: "純新規",
          direction: "directed",
          category: "trade",
          evidenceTitle: null,
          evidenceNote: "",
        },
      ],
    });
    const addOnlyPlan = planWorldGraphPackImport({
      rawJson: addOnlyPack,
      visibleEntries,
      currentDocument: currentDoc,
      policy: "add_only",
    });
    expect(addOnlyPlan.ok).toBe(true);
    if (!addOnlyPlan.ok) return;
    expect(addOnlyPlan.stats.skippedRelations).toBe(1);
    expect(addOnlyPlan.stats.addedRelations).toBe(1);

    // Ensure exported pack round-trips cleanly
    const exportedJson = exportWorldGraphJson(view);
    const roundTrip = planWorldGraphPackImport({
      rawJson: exportedJson,
      visibleEntries,
      currentDocument: currentDoc,
      policy: "skip",
    });
    expect(roundTrip.ok).toBe(true);
    if (roundTrip.ok) {
      expect(roundTrip.stats.unknownNames).toHaveLength(0);
      expect(roundTrip.stats.addedRelations).toBe(0);
    }

    // Clamp lower bound on y
    const lowYPlan = planWorldGraphPackImport({
      rawJson: JSON.stringify({
        format: WORLD_GRAPH_PACK_FORMAT,
        version: 1,
        nodePositions: [{ title: "主人公 アオイ", x: 10, y: 1 }],
      }),
      visibleEntries,
      currentDocument: currentDoc,
      policy: "overwrite",
    });
    expect(lowYPlan.ok).toBe(true);
    if (lowYPlan.ok) {
      expect(lowYPlan.positionsToApply[0]?.position).toEqual({
        x: WORLD_GRAPH_MIN_X,
        y: WORLD_GRAPH_MIN_Y,
      });
    }
  });

  it("シナリオ 5: 極小文字・薄い無効ボタン・固定パレット色が排除され、SSR 描画で新UI要素が出て内部IDが漏れない", () => {
    seedScenarioEntries();
    const panelSrc = readFileSync(PANEL_PATH, "utf8");

    expect(panelSrc).not.toMatch(/text-\[(?:[0-9]|9\.\d+)px\]/);
    expect(panelSrc).not.toMatch(/fontSize="9(?:\.5)?"/);
    expect(panelSrc).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(panelSrc).not.toMatch(/\btext-white\b/);
    expect(panelSrc).not.toMatch(/\b(?:border|bg|text)-(?:emerald|rose|violet|amber|sky|cyan)-/);
    expect(panelSrc).not.toMatch(/hover:brightness-/);

    const html = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: STORY_CONTEXT,
        initialTab: "graph",
      }),
    );

    expect(html).toContain('data-testid="world-graph-undo-btn"');
    expect(html).toContain('data-testid="world-graph-redo-btn"');
    expect(html).toContain('data-testid="world-graph-exchange-toggle-btn"');
    expect(html).toContain('data-testid="world-graph-filter-bar"');
    expect(html).toContain('data-testid="world-graph-search-input"');
    expect(html).toContain('data-testid="world-graph-category-filter"');
    expect(html).toContain('data-testid="world-graph-evidence-only-btn"');
    expect(html).toContain('data-testid="world-graph-filter-count"');

    const visibleText = stripTags(html);
    expect(visibleText).not.toMatch(/\bwb_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\brel_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\baff_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bcut_[a-z0-9_]+\b/i);
    expect(visibleText).not.toMatch(/\bpin_[a-z0-9_]+\b/i);
  });
});
