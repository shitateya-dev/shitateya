import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ShotCastingBoard } from "../features/bible/ShotCastingBoard";
import {
  excludeField,
  extractTimelineCuts,
  overrideField,
} from "../features/bible/shotCastingEngine";
import {
  CSV_UTF8_BOM,
  escapeCsvCell,
  exportShotCastingCsv,
  exportShotCastingJson,
  exportShotCastingMarkdown,
  filterCastingCuts,
  filterCastingScenes,
  planShotCastingImport,
  SHOT_CASTING_PACK_SCHEMA,
} from "../features/bible/shotCastingExport";
import { getShotCastingState, shotCastingActions } from "../features/bible/shotCastingStore";
import { createWorldBibleEntry } from "../features/bible/worldBibleEngine";

const BASE_CONTEXT = {
  projectId: "proj_casting_870",
  projectTitle: "試験作品",
  seriesId: "series_870",
  seriesTitle: "試験シリーズ",
  sharedScopeId: "shared_870",
  episodeId: "ep_870_01",
  episodeTitle: "第1話",
  episodeNumber: 1,
};

function makeEntries() {
  const charA = createWorldBibleEntry({
    entryId: "wb_char_a",
    kind: "character",
    scope: "project",
    title: "葵",
    projectId: BASE_CONTEXT.projectId,
    seriesId: BASE_CONTEXT.seriesId,
    sharedScopeId: BASE_CONTEXT.sharedScopeId,
  });
  const locA = createWorldBibleEntry({
    entryId: "wb_loc_a",
    kind: "location",
    scope: "project",
    title: "駅前ロータリー",
    projectId: BASE_CONTEXT.projectId,
    seriesId: BASE_CONTEXT.seriesId,
    sharedScopeId: BASE_CONTEXT.sharedScopeId,
  });
  return [charA, locA];
}

describe("場面割り当てボードの検索・例外/除外絞り込み・Undo/Redo・香盤表3形式書出＆JSON共有 (Issue #870)", () => {
  beforeEach(() => {
    shotCastingActions.resetAllForTests();
    shotCastingActions.syncContext(BASE_CONTEXT);
  });

  afterEach(() => {
    shotCastingActions.resetAllForTests();
  });

  it("シナリオ 1 & 2: 左一覧検索・状態フィルタ（すべて／例外あり／除外あり）と既存 Undo/Redo 連携", () => {
    const entries = makeEntries();
    const s1 = shotCastingActions.createScene({ title: "現代パート", kindTag: "現代" });
    const s2 = shotCastingActions.createScene({ title: "回想パート", kindTag: "回想" });
    const c1 = shotCastingActions.addManualCut({ name: "C01_駅到着", durationMs: 3000 });
    const c2 = shotCastingActions.addManualCut({ name: "C02_独白カット", durationMs: 4000 });
    shotCastingActions.assignCutToScene(c1.clipId, s1.sceneId);
    shotCastingActions.assignCutToScene(c2.clipId, s2.sceneId);

    shotCastingActions.addCastSubject("cut", c1.clipId, {
      entryId: entries[0].entryId,
      subjectKind: "character",
      fallbackTitle: "葵",
      initialCostumeOrColor: "紺色トレンチコート",
    });
    shotCastingActions.setConditionField(
      "cut",
      c1.clipId,
      "timeOfDay",
      overrideField("夕方", "日没前"),
    );
    shotCastingActions.setConditionField("cut", c2.clipId, "weather", excludeField("回想で非適用"));
    shotCastingActions.setConditionField("scene", s2.sceneId, "weather", excludeField("場面除外"));

    const state = getShotCastingState();
    const input = {
      context: BASE_CONTEXT,
      document: state.document,
      scenes: state.document.scenes,
      cuts: extractTimelineCuts(null, state.document.manualCuts, BASE_CONTEXT.projectId),
      bibleEntries: entries,
      effectiveProjectId: BASE_CONTEXT.projectId,
      effectiveEpisodeId: BASE_CONTEXT.episodeId,
      effectiveEpisodeLabel: BASE_CONTEXT.episodeTitle,
    };

    // 場面フィルタ
    expect(filterCastingScenes(input.scenes, input.document, "回想", "all")).toHaveLength(1);
    expect(filterCastingScenes(input.scenes, input.document, "", "exclude")).toHaveLength(1);
    expect(filterCastingScenes(input.scenes, input.document, "存在しない", "all")).toHaveLength(0);

    // カットフィルタ（語句 AND 例外/除外）
    expect(filterCastingCuts(input, "葵", "override").map((c) => c.clipName)).toEqual([
      "C01_駅到着",
    ]);
    expect(filterCastingCuts(input, "", "exclude").map((c) => c.clipName)).toEqual([
      "C02_独白カット",
    ]);
    expect(filterCastingCuts(input, "トレンチコート", "all").map((c) => c.clipName)).toEqual([
      "C01_駅到着",
    ]);

    // 既存 store Undo / Redo 動作
    expect(getShotCastingState().past.length).toBeGreaterThan(0);
    expect(shotCastingActions.undo()).toBe(true);
    expect(getShotCastingState().future.length).toBeGreaterThan(0);
    expect(shotCastingActions.redo()).toBe(true);
  });

  it("シナリオ 3: Markdown / CSV（BOM＋数式防御） / JSON 3 形式書き出しと内部 ID 完全非露出", () => {
    const entries = makeEntries();
    const s1 = shotCastingActions.createScene({ title: "=悪意見出し", kindTag: "現代" });
    const c1 = shotCastingActions.addManualCut({ name: "C01_テスト", durationMs: 2500 });
    shotCastingActions.assignCutToScene(c1.clipId, s1.sceneId);
    shotCastingActions.addCastSubject("cut", c1.clipId, {
      entryId: entries[0].entryId,
      subjectKind: "character",
      fallbackTitle: "葵",
      initialCostumeOrColor: "+制服",
    });
    shotCastingActions.setConditionField(
      "cut",
      c1.clipId,
      "brandNote",
      overrideField("@危険式", "テスト"),
    );

    const state = getShotCastingState();
    const input = {
      context: BASE_CONTEXT,
      document: state.document,
      scenes: state.document.scenes,
      cuts: extractTimelineCuts(null, state.document.manualCuts, BASE_CONTEXT.projectId),
      bibleEntries: entries,
      effectiveProjectId: BASE_CONTEXT.projectId,
      effectiveEpisodeId: BASE_CONTEXT.episodeId,
      effectiveEpisodeLabel: BASE_CONTEXT.episodeTitle,
    };

    const md = exportShotCastingMarkdown(input);
    const csv = exportShotCastingCsv(input);
    const json = exportShotCastingJson(input);

    // CSV UTF-8 BOM + 数式注入無害化
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeCsvCell("+cmd")).toBe("'+cmd");
    expect(escapeCsvCell("-1")).toBe("'-1");
    expect(escapeCsvCell("@alert")).toBe("'@alert");
    expect(csv).toContain("'=悪意見出し");
    expect(csv).toContain("'@危険式");

    // 3 形式すべてで内部 ID 非露出
    const idPattern = /scene_|clip_|wb_|cast_|ep_|"entryId"|"clipId"|"sceneId"|proj_casting_870/;
    expect(idPattern.test(md)).toBe(false);
    expect(idPattern.test(csv)).toBe(false);
    expect(idPattern.test(json)).toBe(false);
  });

  it("シナリオ 4: JSON 読込（重複 3 方針・範囲/列挙補正・未登録集計・破損防御）", () => {
    const entries = makeEntries();
    const s1 = shotCastingActions.createScene({ title: "現代パート", kindTag: "現代" });
    shotCastingActions.addManualCut({ name: "C01_駅前", durationMs: 3000 });
    const existingScenes = getShotCastingState().document.scenes;
    const existingCuts = extractTimelineCuts(
      null,
      getShotCastingState().document.manualCuts,
      BASE_CONTEXT.projectId,
    );

    // 破損 JSON・不正スキーマ・空入力防御
    expect(planShotCastingImport("", existingScenes, existingCuts, entries, "skip").ok).toBe(false);
    expect(planShotCastingImport("{broken", existingScenes, existingCuts, entries, "skip").ok).toBe(
      false,
    );
    expect(
      planShotCastingImport(
        JSON.stringify({ schema: "invalid.schema", scenes: [], cuts: [] }),
        existingScenes,
        existingCuts,
        entries,
        "skip",
      ).ok,
    ).toBe(false);

    const payload = JSON.stringify({
      schema: SHOT_CASTING_PACK_SCHEMA,
      version: 1,
      scenes: [
        { title: "現代パート", kindTag: "重複", summary: "上書き対象" },
        { title: "新規\u0000場面", kindTag: "回想", summary: "制御文字テスト" },
      ],
      cuts: [
        {
          name: "C01_駅前",
          durationMs: 50,
          sceneTitle: "現代パート",
          conditions: {
            unknownKey: { mode: "override", value: "無効" },
            timeOfDay: { mode: "override", value: "朝", reason: "修正" },
          },
          cast: [
            { title: "葵", subjectKind: "character", presence: "override" },
            { title: "未登録の旅人", subjectKind: "alien", presence: "override" },
          ],
        },
      ],
    });

    const skipPlan = planShotCastingImport(payload, existingScenes, existingCuts, entries, "skip");
    expect(skipPlan.ok).toBe(true);
    expect(skipPlan.skipped).toBe(2);
    expect(skipPlan.added).toBe(1);

    const overwritePlan = planShotCastingImport(
      payload,
      existingScenes,
      existingCuts,
      entries,
      "overwrite",
    );
    expect(overwritePlan.overwritten).toBe(2);
    expect(overwritePlan.clamped).toBe(3); // durationMs, unknownKey, subjectKind "alien"
    expect(overwritePlan.unregisteredNames).toEqual(["未登録の旅人"]);
    expect(overwritePlan.scenes.find((s) => s.targetSceneId === s1.sceneId)?.action).toBe("update");
    expect(overwritePlan.message).toContain("未登録 1件（未登録の旅人）");

    const renamePlan = planShotCastingImport(
      payload,
      existingScenes,
      existingCuts,
      entries,
      "rename",
    );
    expect(renamePlan.scenes.some((s) => s.title === "現代パート (2)")).toBe(true);
    expect(renamePlan.cuts.some((c) => c.name === "C01_駅前 (2)")).toBe(true);
  });

  it("シナリオ 5: トークン規約（10px以上・disabled:opacity-100・固定色/裸hoverゼロ・単一重複ラベル）と描画検証", () => {
    const boardSrc = readFileSync(
      resolve(process.cwd(), "src/features/bible/ShotCastingBoard.tsx"),
      "utf8",
    );
    const exportSrc = readFileSync(
      resolve(process.cwd(), "src/features/bible/shotCastingExport.ts"),
      "utf8",
    );

    expect(boardSrc.match(/text-\[[0-9](?:\.[0-9]+)?px\]/g) ?? []).toEqual([]);
    expect(boardSrc.match(/disabled:opacity-(?!100\b)\S+/g) ?? []).toEqual([]);
    expect(boardSrc.match(/\btext-white\b/g) ?? []).toEqual([]);
    expect(boardSrc.match(/(?<!enabled:)hover:brightness-/g) ?? []).toEqual([]);
    expect(boardSrc.match(/(?:bg|text|border)-\[#[0-9a-fA-F]{3,8}\]/g) ?? []).toEqual([]);
    expect(boardSrc.split("重複時の扱い").length - 1).toBe(1);
    expect(exportSrc.match(/#[0-9a-fA-F]{3,8}/g) ?? []).toEqual([]);

    const entries = makeEntries();
    shotCastingActions.createScene({ title: "現代パート", kindTag: "現代" });
    shotCastingActions.addManualCut({ name: "C01_駅到着", durationMs: 3000 });

    const html = renderToStaticMarkup(
      createElement(ShotCastingBoard, {
        context: BASE_CONTEXT,
        bibleEntries: entries,
        timeline: null,
      }),
    );

    expect(html).toContain('data-testid="casting-sidebar-filter-bar"');
    expect(html).toContain('data-testid="casting-tools-bar"');
    expect(html).toContain("場面 1 / 1 · カット 1 / 1");
    expect(html).toContain("戻す");
    expect(html).toContain("やり直す");
    expect(html).toContain("書出・共有");
  });
});
