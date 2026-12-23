import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ScriptStoryboardPanel } from "../features/storyboard/ScriptStoryboardPanel";
import {
  buildScriptBeatUsageMap,
  createDefaultScriptDocument,
} from "../features/storyboard/scriptStoryboardEngine";
import {
  CSV_UTF8_BOM,
  collectScriptSpeakers,
  escapeCsvCell,
  exportScriptBreakdownCsv,
  exportScriptBreakdownJson,
  exportScriptBreakdownMarkdown,
  filterScriptDocumentBeats,
  planScriptBreakdownImport,
  SCRIPT_BREAKDOWN_PACK_SCHEMA,
} from "../features/storyboard/scriptStoryboardExport";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";

const ROOT = path.resolve(__dirname, "../..");

describe("Issue #868: 脚本・コンテ変換のビート検索・絞り込み・3形式書出共有・ボタン状態統一シナリオ", () => {
  it("シナリオ 1: 語句・種別（すべて・セリフ・ト書き・未割当）・話者での絞り込みと件数算出・一括解除が動作する", () => {
    const script = createDefaultScriptDocument();
    const cuts = createDefaultStoryboardCuts();
    const usageMap = buildScriptBeatUsageMap(script, cuts);
    const speakers = collectScriptSpeakers(script);
    expect(speakers.length).toBeGreaterThan(0);

    const allRes = filterScriptDocumentBeats(script, usageMap, {
      query: "",
      kind: "all",
      speaker: "",
    });
    expect(allRes.isFiltering).toBe(false);
    expect(allRes.matchedBeats).toBe(allRes.totalBeats);
    expect(allRes.totalBeats).toBeGreaterThan(0);

    const dialogueRes = filterScriptDocumentBeats(script, usageMap, {
      query: "",
      kind: "dialogue",
      speaker: "",
    });
    expect(dialogueRes.isFiltering).toBe(true);
    expect(dialogueRes.scenes.every((s) => s.beats.every((b) => b.kind === "dialogue"))).toBe(true);

    const actionRes = filterScriptDocumentBeats(script, usageMap, {
      query: "",
      kind: "action",
      speaker: "",
    });
    expect(actionRes.scenes.every((s) => s.beats.every((b) => b.kind === "action"))).toBe(true);
    expect(dialogueRes.matchedBeats + actionRes.matchedBeats).toBe(allRes.totalBeats);

    const unusedRes = filterScriptDocumentBeats(script, usageMap, {
      query: "",
      kind: "unused",
      speaker: "",
    });
    expect(
      unusedRes.scenes.every((s) => s.beats.every((b) => (usageMap[b.beatId] ?? []).length === 0)),
    ).toBe(true);

    const targetSpeaker = speakers[0];
    const speakerRes = filterScriptDocumentBeats(script, usageMap, {
      query: "",
      kind: "all",
      speaker: targetSpeaker,
    });
    expect(speakerRes.matchedBeats).toBeGreaterThan(0);
    expect(
      speakerRes.scenes.every((s) =>
        s.beats.every((b) => b.kind === "dialogue" && b.speakerName === targetSpeaker),
      ),
    ).toBe(true);

    const noMatchRes = filterScriptDocumentBeats(script, usageMap, {
      query: "存在しないキーワード_xyz_999",
      kind: "all",
      speaker: "",
    });
    expect(noMatchRes.matchedBeats).toBe(0);
    expect(noMatchRes.scenes).toHaveLength(0);
  });

  it("シナリオ 2: 3形式（Markdown・CSV［UTF-8 BOM・数式防御］・JSON）書き出しで内部識別子が一切露出しない", () => {
    const base = createDefaultScriptDocument();
    const firstScene = base.scenes[0];
    const firstBeat = firstScene.beats[0];
    const script = {
      ...base,
      scenes: [
        {
          ...firstScene,
          beats: [
            {
              ...firstBeat,
              text: '=HYPERLINK("https://evil.example","罠"),改行\n"引用"|縦線',
            },
            ...firstScene.beats.slice(1),
          ],
        },
        ...base.scenes.slice(1),
      ],
    };
    const cuts = createDefaultStoryboardCuts();
    const usageMap = buildScriptBeatUsageMap(script, cuts);

    // 数式注入防御（=, +, -, @, \t, \r）
    expect(escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeCsvCell("+1+2")).toBe("'+1+2");
    expect(escapeCsvCell("-cmd")).toBe("'-cmd");
    expect(escapeCsvCell("@evil")).toBe("'@evil");
    expect(escapeCsvCell("\tlead")).toBe("'\tlead");
    expect(escapeCsvCell('a,"b"')).toBe('"a,""b"""');

    const md = exportScriptBreakdownMarkdown(script, usageMap);
    const csv = exportScriptBreakdownCsv(script, usageMap);
    const json = exportScriptBreakdownJson(script, usageMap);

    expect(md).toContain("| 種別 | 話者 | 本文 | 割当カット | 状態 |");
    expect(md).toContain("\\|縦線");
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv).toContain("'=HYPERLINK");

    const parsed = JSON.parse(json);
    expect(parsed.schema).toBe(SCRIPT_BREAKDOWN_PACK_SCHEMA);
    expect(Array.isArray(parsed.scenes)).toBe(true);

    // すべての書き出し形式に内部識別子が含まれない
    for (const [label, output] of [
      ["Markdown", md],
      ["CSV", csv],
      ["JSON", json],
    ] as const) {
      expect(output, `${label} must not leak scriptId`).not.toContain(script.scriptId);
      expect(output, `${label} must not leak sceneId`).not.toContain(firstScene.sceneId);
      expect(output, `${label} must not leak beatId`).not.toContain(firstBeat.beatId);
      expect(output, `${label} must not leak id keys`).not.toMatch(
        /"(?:scriptId|sceneId|beatId|cutId|bibleEntryId|id)"/,
      );
      expect(output, `${label} must not leak internal prefixes`).not.toMatch(
        /(?:script_|scene_|beat_|cut_|wb_)[a-z0-9]/i,
      );
    }
  });

  it("シナリオ 3: JSON 共有読込で重複3方針（スキップ・上書き・別名追加）・種別補正・制御文字除去・破損防御が動作する", () => {
    const script = createDefaultScriptDocument();
    const firstLoc = script.scenes[0].locationName;

    const dirtyPack = JSON.stringify({
      schema: SCRIPT_BREAKDOWN_PACK_SCHEMA,
      title: "共有テスト脚本\u0007",
      scenes: [
        {
          sceneCode: "S01",
          heading: `${firstLoc}・朝`,
          locationName: firstLoc,
          timeOfDay: "朝",
          beats: [
            { kind: "unknown_kind", speaker: "アオイ", text: "補正されるト書き\u001b" },
            { kind: "dialogue", speaker: "", text: "話者補完セリフ" },
            { kind: "action", text: "   " },
          ],
        },
        {
          sceneCode: "S99",
          heading: "屋上・夜",
          locationName: "屋上",
          timeOfDay: "夜",
          beats: [{ kind: "dialogue", speaker: "レン", text: "星がきれいだね" }],
        },
        {
          sceneCode: "S_EMPTY",
          heading: "空場面",
          locationName: "空場面",
          beats: [],
        },
      ],
    });

    // 1) skip: 既存場面を維持し新規場面のみ追加
    const skipPlan = planScriptBreakdownImport(script, dirtyPack, "skip");
    expect(skipPlan.error).toBeNull();
    expect(skipPlan.shouldApply).toBe(true);
    expect(skipPlan.addedScenes).toBe(1);
    expect(skipPlan.skippedScenes).toBe(2); // 重複1 + 空場面1
    expect(skipPlan.adjustedCount).toBeGreaterThanOrEqual(4);
    expect(skipPlan.rawText).toContain("○ 屋上・夜");
    expect(skipPlan.rawText).toContain("レン「星がきれいだね」");
    expect(skipPlan.rawText).not.toContain("補正されるト書き");

    // skip で新規場面が無い場合は shouldApply=false（既存割当・rev 保護）
    const onlyDupPack = JSON.stringify({
      schema: SCRIPT_BREAKDOWN_PACK_SCHEMA,
      title: "重複のみ",
      scenes: [
        {
          sceneCode: "S01",
          heading: firstLoc,
          locationName: firstLoc,
          beats: [{ kind: "action", text: "置き換えられない" }],
        },
      ],
    });
    const noopSkip = planScriptBreakdownImport(script, onlyDupPack, "skip");
    expect(noopSkip.error).toBeNull();
    expect(noopSkip.shouldApply).toBe(false);
    expect(noopSkip.rawText).toBeNull();

    // 2) overwrite: 重複場面を補正済みデータで更新
    const overwritePlan = planScriptBreakdownImport(script, dirtyPack, "overwrite");
    expect(overwritePlan.error).toBeNull();
    expect(overwritePlan.overwrittenScenes).toBe(1);
    expect(overwritePlan.rawText).toContain("（補正されるト書き）");
    expect(overwritePlan.rawText).toContain("人物「話者補完セリフ」");
    expect(overwritePlan.rawText).not.toContain("\u001b");

    // 3) rename: 同名場面を別名で追加
    const renamePlan = planScriptBreakdownImport(script, dirtyPack, "rename");
    expect(renamePlan.error).toBeNull();
    expect(renamePlan.renamedScenes).toBe(1);
    expect(renamePlan.rawText).toContain(`${firstLoc} (2)`);

    // 4) 破損 JSON / 非対応スキーマを安全拒否
    expect(planScriptBreakdownImport(script, "{broken", "skip").error).not.toBeNull();
    expect(
      planScriptBreakdownImport(script, JSON.stringify({ schema: "other.v9", scenes: [] }), "skip")
        .error,
    ).not.toBeNull();
    expect(planScriptBreakdownImport(script, "   ", "skip").error).not.toBeNull();
  });

  it("シナリオ 4: パネル描画・裸 hover:brightness 解消・disabled:opacity ゼロ・重複時単一ラベル・内部ID非露出を確認する", () => {
    const script = createDefaultScriptDocument();
    const cuts = createDefaultStoryboardCuts();
    const html = renderToStaticMarkup(
      createElement(ScriptStoryboardPanel, {
        scriptDocument: script,
        cuts,
        selectedCutId: cuts[0]?.cutId ?? null,
        bibleEntries: [],
        highlightedTarget: null,
        onImportScriptText: () => {},
        onReviseScriptText: () => {},
        onEditBeatText: () => {},
        onEditSceneMeta: () => {},
        onBindLocation: () => {},
        onBindCharacter: () => {},
        onAutoBindBible: () => {},
        onAssignBeatsToNewCut: () => {},
        onAssignBeatsToExistingCut: () => {},
        onUnassignBeatFromCut: () => {},
        onSetCutDialogueApproved: () => {},
        onApplyRevisionDecisions: () => {},
        onSelectCut: () => {},
        onJumpToCutSource: () => {},
        onClearHighlight: () => {},
      }),
    );

    expect(html).toContain('data-testid="script-exchange-toggle-btn"');
    expect(html).toContain('data-testid="script-beat-filter-bar"');
    expect(html).toContain('data-testid="script-beat-search-input"');
    expect(html).toContain('data-testid="script-beat-speaker-select"');
    expect(html).toContain('data-testid="script-beat-filter-count"');
    expect(html).toContain('data-testid="script-beat-filter-clear-btn"');

    const src = fs.readFileSync(
      path.join(ROOT, "src/features/storyboard/ScriptStoryboardPanel.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).toContain("enabled:hover:brightness-110");
    expect(src).not.toMatch(/disabled:opacity-\d+/);
    expect(src).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?px)\]/);
    expect(src).not.toContain("text-white");
    expect((src.match(/重複時:/g) ?? []).length).toBe(1);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(0);
  });
});
