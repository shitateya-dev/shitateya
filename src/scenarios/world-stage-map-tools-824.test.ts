import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createEmptyShotCastingDocument } from "../features/bible/shotCastingEngine";
import { WorldStageMapPanel } from "../features/bible/WorldStageMapPanel";
import type { WorldBibleContext, WorldBibleEntry } from "../features/bible/worldBibleEngine";
import {
  type ResolvedMapPin,
  WORLD_MAP_PIN_COLOR_META,
} from "../features/bible/worldGraphMapEngine";
import { worldGraphMapActions } from "../features/bible/worldGraphMapStore";
import {
  buildWorldStageMapCsv,
  buildWorldStageMapJson,
  buildWorldStageMapMarkdown,
  escapeCsvCell,
  filterWorldStageMapPins,
  planWorldStageMapImport,
  WORLD_STAGE_MAP_PACK_SCHEMA,
} from "../features/bible/worldStageMapExport";

function makeEntry(
  entryId: string,
  title: string,
  summary = "",
  rules: string[] = [],
): WorldBibleEntry {
  return {
    entryId,
    scope: "project",
    kind: "location",
    title,
    disambiguationTag: "",
    seriesId: null,
    sharedScopeId: null,
    projectId: "proj_test_824",
    summary,
    rules,
    details: "",
    tags: [],
    linkedSamples: [],
    createdAtIso: "2026-12-23T00:00:00.000Z",
    updatedAtIso: "2026-12-23T00:00:00.000Z",
  };
}

function makeResolvedPin(
  pinId: string,
  entry: WorldBibleEntry,
  xPercent: number,
  yPercent: number,
  color: "emerald" | "sky" | "amber" | "rose" | "violet",
  regionNote: string,
  cutCount: number,
): ResolvedMapPin {
  return {
    pin: {
      pinId,
      locationEntryId: entry.entryId,
      xPercent,
      yPercent,
      color,
      regionNote,
      updatedAtIso: "2026-12-23T00:00:00.000Z",
    },
    locationEntry: entry,
    linkedSamples: [],
    appearingCuts: Array.from({ length: cutCount }, (_, idx) => ({
      clipId: `cut_${pinId}_${idx}`,
      clipName: `C0${idx + 1}`,
      orderIndex: idx,
      sceneId: null,
      sceneTitle: null,
      timeOfDay: null,
      weather: null,
      sourceLevel: null,
      castMembers: [],
    })),
    appearingScenes: [],
    relatedRelationCount: 0,
  };
}

const TEST_CONTEXT: WorldBibleContext = {
  projectId: "proj_test_824",
  projectTitle: "舞台地図検証",
  seriesId: null,
  seriesTitle: null,
};

describe("Issue #824: 舞台地図の検索・絞り込み・Undo/Redo・3形式書出・JSON共有・視認性改善 シナリオ", () => {
  beforeEach(() => {
    worldGraphMapActions.resetAllForTests();
  });

  it("シナリオ 1: 名前・移動メモ・色・登場カット有無で地点ピンを絞り込みできる", () => {
    const locA = makeEntry("wb_loc_a", "旧港の石畳", "海沿いの街角", ["夜撮影は照明必須"]);
    const locB = makeEntry("wb_loc_b", "赤レンガ倉庫", "屋内セット");
    const pinA = makeResolvedPin("pin_a", locA, 20, 30, "emerald", "駅北口から徒歩8分", 2);
    const pinB = makeResolvedPin("pin_b", locB, 65, 55, "amber", "スタジオBから車で20分", 0);

    expect(
      filterWorldStageMapPins([pinA, pinB], { query: "徒歩8分", color: "all", cutsOnly: false }),
    ).toHaveLength(1);
    expect(
      filterWorldStageMapPins([pinA, pinB], { query: "", color: "amber", cutsOnly: false })[0]
        ?.locationEntry.title,
    ).toBe("赤レンガ倉庫");
    expect(
      filterWorldStageMapPins([pinA, pinB], { query: "", color: "all", cutsOnly: true })[0]
        ?.locationEntry.title,
    ).toBe("旧港の石畳");
    expect(
      filterWorldStageMapPins([pinA, pinB], {
        query: "存在しない場所",
        color: "all",
        cutsOnly: false,
      }),
    ).toHaveLength(0);
  });

  it("シナリオ 2: 3形式書出（Markdown / CSV / JSON）で内部IDを露出せず CSV 数式注入も無害化する", () => {
    const locA = makeEntry("wb_secret_a", "=SUM(A1:A2)旧港", "海沿い|夜景", ["静粛エリア"]);
    const pinA = makeResolvedPin("pin_secret_1", locA, 24.5, 60.2, "sky", "北門から5分", 3);
    const cfg = {
      mapTitle: "港町ロケ地図",
      scaleLabel: "1:5000",
      backgroundImageUrl: null,
      backgroundImageName: null,
    };

    const md = buildWorldStageMapMarkdown(cfg, [pinA]);
    expect(md).toContain("# 港町ロケ地図");
    expect(md).toContain(WORLD_MAP_PIN_COLOR_META.sky.labelJa);
    expect(md).toContain("海沿い\\|夜景");
    expect(md).not.toContain("wb_secret_a");
    expect(md).not.toContain("pin_secret_1");

    const csv = buildWorldStageMapCsv(cfg, [pinA]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(A1:A2)旧港");
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");
    expect(escapeCsvCell("+123")).toBe("'+123");
    expect(escapeCsvCell("-10")).toBe("'-10");
    expect(csv).not.toContain("wb_secret_a");
    expect(csv).not.toContain("pin_secret_1");

    const json = buildWorldStageMapJson(cfg, [pinA]);
    expect(json).not.toContain("wb_secret_a");
    expect(json).not.toContain("pin_secret_1");
    expect(json).not.toContain('"entryId"');
    expect(json).not.toContain('"pinId"');
  });

  it("シナリオ 3: JSON レイアウト読込（3方針・座標クランプ・色列挙補正・未登録場所報告・破損防御）", () => {
    const locA = makeEntry("wb_a", "旧港の石畳");
    const locB = makeEntry("wb_b", "山頂展望台");
    const existingPinA = makeResolvedPin("pin_a", locA, 30, 40, "emerald", "元メモ", 1);

    // 破損 JSON / 非対応スキーマ防御
    expect(planWorldStageMapImport("{bad", "skip", [locA, locB], [existingPinA]).ok).toBe(false);
    expect(
      planWorldStageMapImport(
        JSON.stringify({ schema: "other", version: 1, pins: [] }),
        "skip",
        [locA, locB],
        [existingPinA],
      ).ok,
    ).toBe(false);

    const payload = JSON.stringify({
      schema: WORLD_STAGE_MAP_PACK_SCHEMA,
      version: 1,
      mapTitle: "共有ロケ地図",
      scaleLabel: "1:2000",
      pins: [
        {
          locationTitle: "旧港の石畳",
          xPercent: 140,
          yPercent: -20,
          color: "invalid_color",
          regionNote: "更新メモ\u0007",
        },
        {
          locationTitle: "山頂展望台",
          xPercent: 72.5,
          yPercent: 18.2,
          color: "violet",
          regionNote: "ロープウェイ山頂",
        },
        {
          locationTitle: "未登録の港",
          xPercent: 50,
          yPercent: 50,
          color: "sky",
        },
      ],
    });

    // skip / unpinned_only: 既存を維持し未配置のみ追加
    const skipPlan = planWorldStageMapImport(payload, "skip", [locA, locB], [existingPinA]);
    expect(skipPlan.ok).toBe(true);
    expect(skipPlan.added).toBe(1);
    expect(skipPlan.skipped).toBe(1);
    expect(skipPlan.missingLocations).toEqual(["未登録の港"]);

    const unpinnedPlan = planWorldStageMapImport(
      payload,
      "unpinned_only",
      [locA, locB],
      [existingPinA],
    );
    expect(unpinnedPlan.added).toBe(1);
    expect(unpinnedPlan.skipped).toBe(1);

    // overwrite: 座標クランプ・色補正・制御文字除去
    const overwritePlan = planWorldStageMapImport(
      payload,
      "overwrite",
      [locA, locB],
      [existingPinA],
    );
    expect(overwritePlan.overwritten).toBe(1);
    expect(overwritePlan.added).toBe(1);
    expect(overwritePlan.clamped).toBe(3);
    const updatedA = overwritePlan.items.find((i) => i.locationEntryId === "wb_a");
    expect(updatedA?.xPercent).toBe(100);
    expect(updatedA?.yPercent).toBe(0);
    expect(updatedA?.color).toBe("emerald");
    expect(updatedA?.regionNote).toBe("更新メモ");
  });

  it("シナリオ 4: パネル描画で検索バー・Undo/Redo・共有欄が表示され、極小文字と固定パレット色がゼロ", () => {
    const loc = makeEntry("wb_loc_1", "旧港の石畳", "海沿い");
    const html = renderToStaticMarkup(
      createElement(WorldStageMapPanel, {
        context: TEST_CONTEXT,
        visibleEntries: [loc],
        libraryEntries: [],
        castingDocument: createEmptyShotCastingDocument(),
        resolveAssetThumbUrl: () => "",
        onOpenLibraryAsset: () => {},
        onJumpToArticle: () => {},
        onJumpToGraphNode: () => {},
        onJumpToCastingCut: () => {},
        onJumpToCastingScene: () => {},
        onCreateEntry: () => {},
        defaultExchangeOpen: true,
      }),
    );

    expect(html).toContain('data-testid="world-map-filter-bar"');
    expect(html).toContain('data-testid="world-map-undo-btn"');
    expect(html).toContain('data-testid="world-map-redo-btn"');
    expect(html).toContain('data-testid="world-map-exchange-drawer"');
    expect(html).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(html).not.toMatch(/disabled:opacity-\d+/);
    expect(html).not.toContain("border-emerald-500");
    expect(html).not.toContain("border-violet-500");
    expect(html).not.toContain("border-rose-500");
    expect(html).not.toContain("border-amber-500");
    expect(html).not.toContain("text-white");
    expect(html).not.toContain('font-size="9"');
  });
});
