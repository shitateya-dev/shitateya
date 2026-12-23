import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  type CutReviewAnnotation,
  createCutReviewAnnotation,
  createDefaultReviewAnnotations,
} from "../features/storyboard/cutReviewEngine";
import { ProductionProgressDashboardPanel } from "../features/storyboard/ProductionProgressDashboardPanel";
import {
  computeProductionProgressReport,
  exportProductionProgressToCsv,
  exportProductionProgressToMarkdown,
  filterProgressCutRows,
  parseTargetDurationSeconds,
  UNASSIGNED_ASSIGNEE_LABEL,
} from "../features/storyboard/productionProgressEngine";
import {
  createDefaultStoryboardCuts,
  createStoryboardCut,
  type StoryboardCut,
} from "../features/storyboard/storyboardEngine";

const INTERNAL_ID_PATTERN = /\b(?:cut|ver|ann|script|beat|scene|char)_[a-zA-Z0-9_-]+\b/;

const HEX_COLOR_CLASS_PATTERN =
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via|placeholder:text)-\[#[0-9a-fA-F]{3,8}\]/;

const TAILWIND_PALETTE_CLASS_PATTERN =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|zinc|neutral|gray|stone|black|white|amber|red|green|blue|emerald|cyan|purple|rose|sky|yellow)(?:-[0-9]{2,3})?(?:\/[0-9]{1,3})?\b/;

/** Minimal RFC4180 CSV parser for round-trip verification of exported reports. */
function parseRfc4180Csv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;

  while (i < csv.length) {
    const ch = csv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          cell += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        cell += ch;
        i += 1;
      }
    } else if (ch === '"') {
      inQuotes = true;
      i += 1;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      i += 1;
    } else if (ch === "\r" && csv[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 2;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else {
      cell += ch;
      i += 1;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function stripHtmlTags(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ");
}

function makeRichTestDataset(): {
  cuts: StoryboardCut[];
  annotations: CutReviewAnnotation[];
} {
  const c1 = createStoryboardCut({
    cutId: "cut_clean_001",
    cutCode: "C-001",
    title: "完パケ済み導入",
    durationMs: 4_000,
    finalMediaPath: "/media/c001_final.mp4",
    finalMediaName: "c001_final.mp4",
    useFinalMedia: true,
    dialogue: "おはようございます。",
    audioAttachment: { label: "朝の環境音_final.wav", offsetMs: 0 },
    versions: [
      {
        versionId: "ver_clean_001_v1",
        versionLabel: "v1",
        title: "本番採用",
        mediaUrl: "data:image/svg+xml;utf8,<svg/>",
        mediaName: "c001_final.mp4",
        sourcePath: "/media/c001_final.mp4",
        isFinalMedia: true,
        createdAt: "2026-12-23T00:00:00.000Z",
        summary: "承認済み",
        status: "approved",
        referenceSnapshot: {
          settingVersionLabel: "v1",
          scriptVersionLabel: "rev.1",
          storyContextSnapshot: null,
        },
      },
    ],
    activeVersionId: "ver_clean_001_v1",
    approvedVersionId: "ver_clean_001_v1",
  });

  const c2 = createStoryboardCut({
    cutId: "cut_special_chars_002",
    cutCode: "C-002",
    title: '街角, "夕暮れ" | 改行\nテスト',
    durationMs: 5_500,
    useFinalMedia: false,
    dialogue: '「待って、今行くから」\n"本当に？" | 確認',
    audioAttachment: null,
    versions: [
      {
        versionId: "ver_special_002_v1",
        versionLabel: "v1",
        title: "差し戻し版",
        mediaUrl: "data:image/svg+xml;utf8,<svg/>",
        mediaName: "c002_v1.svg",
        sourcePath: null,
        isFinalMedia: false,
        createdAt: "2026-12-23T00:05:00.000Z",
        summary: "構図修正",
        status: "changes_requested",
        referenceSnapshot: {
          settingVersionLabel: "v1",
          scriptVersionLabel: "rev.1",
          storyContextSnapshot: null,
        },
      },
    ],
    activeVersionId: "ver_special_002_v1",
    approvedVersionId: null,
  });

  const c3 = createStoryboardCut({
    cutId: "cut_no_dialogue_003",
    cutCode: "C-003",
    title: "無言の振り返り",
    durationMs: 2_500,
    useFinalMedia: false,
    dialogue: "   ",
    audioAttachment: { label: "足音SE", offsetMs: 0 },
    versions: [
      {
        versionId: "ver_no_dialogue_003_v1",
        versionLabel: "v1",
        title: "確認待ち",
        mediaUrl: "data:image/svg+xml;utf8,<svg/>",
        mediaName: "c003_v1.svg",
        sourcePath: null,
        isFinalMedia: false,
        createdAt: "2026-12-23T00:10:00.000Z",
        summary: "レビュー中",
        status: "in_review",
        referenceSnapshot: {
          settingVersionLabel: "v1",
          scriptVersionLabel: "rev.1",
          storyContextSnapshot: null,
        },
      },
    ],
    activeVersionId: "ver_no_dialogue_003_v1",
    approvedVersionId: null,
  });

  const c4 = createStoryboardCut({
    cutId: "cut_draft_004",
    cutCode: "C-004",
    title: "エンディング仮置き",
    durationMs: 3_000,
    useFinalMedia: false,
    dialogue: "",
    audioAttachment: null,
    versions: [
      {
        versionId: "ver_draft_004_v1",
        versionLabel: "v1",
        title: "作業中ラフ",
        mediaUrl: "data:image/svg+xml;utf8,<svg/>",
        mediaName: "c004_v1.svg",
        sourcePath: null,
        isFinalMedia: false,
        createdAt: "2026-12-23T00:15:00.000Z",
        summary: "仮置き",
        status: "draft",
        referenceSnapshot: {
          settingVersionLabel: "v1",
          scriptVersionLabel: "rev.1",
          storyContextSnapshot: null,
        },
      },
    ],
    activeVersionId: "ver_draft_004_v1",
    approvedVersionId: null,
  });

  const annotations: CutReviewAnnotation[] = [
    createCutReviewAnnotation({
      annotationId: "ann_sato_open_001",
      cutId: c2.cutId,
      localFrameIndex: 10,
      targetVersionId: "ver_special_002_v1",
      locationPin: { x: 0.4, y: 0.5 },
      assignee: "作画・佐藤",
      instruction: "右肩の影を調整",
      status: "open",
    }),
    createCutReviewAnnotation({
      annotationId: "ann_unassigned_002",
      cutId: c2.cutId,
      localFrameIndex: 25,
      targetVersionId: "ver_special_002_v1",
      locationPin: { x: 0.6, y: 0.3 },
      assignee: "   ",
      instruction: "看板の誤字確認",
      status: "needs_attention",
    }),
    createCutReviewAnnotation({
      annotationId: "ann_sato_progress_003",
      cutId: c3.cutId,
      localFrameIndex: 5,
      targetVersionId: "ver_no_dialogue_003_v1",
      locationPin: { x: 0.2, y: 0.2 },
      assignee: "作画・佐藤",
      instruction: "髪揺れの補間",
      status: "in_progress",
    }),
    createCutReviewAnnotation({
      annotationId: "ann_resolved_004",
      cutId: c1.cutId,
      localFrameIndex: 0,
      targetVersionId: "ver_clean_001_v1",
      locationPin: { x: 0.5, y: 0.5 },
      assignee: "演出・田中",
      instruction: "確認済み",
      status: "resolved",
    }),
    createCutReviewAnnotation({
      annotationId: "ann_orphan_deleted_cut",
      cutId: "cut_deleted_999",
      localFrameIndex: 0,
      targetVersionId: "ver_deleted_999_v1",
      locationPin: { x: 0.5, y: 0.5 },
      assignee: "幽霊担当",
      instruction: "削除済みカットへの孤立注釈",
      status: "open",
    }),
  ];

  return { cuts: [c1, c2, c3, c4], annotations };
}

describe("Issue #669: 作品横断のカット進捗・担当者負荷・納品前リスク確認と進捗チェックシート書き出し", () => {
  it("既定の絵コンテデータから承認率・本番差し替え・未完了修正指示・担当者負荷を正確に集計する", () => {
    const cuts = createDefaultStoryboardCuts();
    const annotations = createDefaultReviewAnnotations(cuts);
    const report = computeProductionProgressReport({
      cuts,
      annotations,
      fps: 30,
      targetDurationSeconds: 15,
    });

    expect(report.totalCuts).toBe(3);
    expect(report.approvedCount).toBe(2);
    expect(report.approvalRatePercent).toBe(66.7);
    expect(report.finalizedCount).toBe(0);
    expect(report.finalizedRatePercent).toBe(0);
    expect(report.totalDurationMs).toBe(12_000);
    expect(report.totalDurationSeconds).toBe(12);
    expect(report.targetComparison.status).toBe("under");
    expect(report.targetComparison.diffSeconds).toBe(-3);
    expect(report.unresolvedAnnotationCount).toBe(2);
    expect(report.assigneeWorkloads.map((w) => [w.assignee, w.totalUnresolved])).toEqual([
      ["作画・佐藤", 1],
      ["仕上・高橋", 1],
    ]);
    expect(report.rows.map((r) => r.cutCode)).toEqual(["C-001", "C-002", "C-003"]);
  });

  it("5種類の納品前リスク・ステータス別絞り込み・担当者未設定集約・孤立注釈除外を検証する", () => {
    const { cuts, annotations } = makeRichTestDataset();
    const report = computeProductionProgressReport({ cuts, annotations, fps: 24 });

    expect(report.totalCuts).toBe(4);
    expect(report.approvedCount).toBe(1);
    expect(report.approvalRatePercent).toBe(25);
    expect(report.finalizedCount).toBe(1);
    expect(report.finalizedRatePercent).toBe(25);
    expect(report.riskCutCount).toBe(3);
    expect(report.unresolvedAnnotationCount).toBe(3);
    expect(report.annotationStatusCounts.resolved).toBe(1);

    // 担当者負荷（降順・空欄は担当者未設定へ集約・孤立注釈は無視）
    expect(report.assigneeWorkloads).toEqual([
      {
        assignee: "作画・佐藤",
        isUnassigned: false,
        openCount: 1,
        inProgressCount: 1,
        needsAttentionCount: 0,
        totalUnresolved: 2,
      },
      {
        assignee: UNASSIGNED_ASSIGNEE_LABEL,
        isUnassigned: true,
        openCount: 0,
        inProgressCount: 0,
        needsAttentionCount: 1,
        totalUnresolved: 1,
      },
    ]);

    // 各カットのリスク検出
    expect(report.rows[0].risks).toEqual([]);
    expect(report.rows[1].risks.map((r) => r.code)).toEqual([
      "rough_board",
      "open_annotations",
      "changes_requested",
      "missing_audio",
    ]);
    expect(report.rows[2].risks.map((r) => r.code)).toEqual([
      "rough_board",
      "open_annotations",
      "missing_dialogue",
    ]);
    expect(report.rows[3].risks.map((r) => r.code)).toEqual([
      "rough_board",
      "missing_dialogue",
      "missing_audio",
    ]);

    // 絞り込みと検索
    expect(filterProgressCutRows(report.rows, "has_risk").map((r) => r.cutCode)).toEqual([
      "C-002",
      "C-003",
      "C-004",
    ]);
    expect(filterProgressCutRows(report.rows, "approved").map((r) => r.cutCode)).toEqual(["C-001"]);
    expect(filterProgressCutRows(report.rows, "changes_requested").map((r) => r.cutCode)).toEqual([
      "C-002",
    ]);
    expect(filterProgressCutRows(report.rows, "all", "音声未紐づけ").map((r) => r.cutCode)).toEqual(
      ["C-002", "C-004"],
    );
  });

  it("0カット時（ゼロ除算ガード）および目標尺の不正値（0・負数・NaN・空文字）でも安全に集計・出力する", () => {
    const emptyReport = computeProductionProgressReport({
      cuts: [],
      annotations: [
        createCutReviewAnnotation({
          annotationId: "ann_orphan_empty",
          cutId: "cut_missing",
          localFrameIndex: 0,
          targetVersionId: "ver_missing",
          locationPin: { x: 0.5, y: 0.5 },
          assignee: "",
          instruction: "孤立",
          status: "open",
        }),
      ],
      fps: 30,
      targetDurationSeconds: "-10",
    });

    expect(emptyReport.totalCuts).toBe(0);
    expect(emptyReport.approvalRatePercent).toBe(0);
    expect(emptyReport.finalizedRatePercent).toBe(0);
    expect(emptyReport.totalDurationSeconds).toBe(0);
    expect(emptyReport.unresolvedAnnotationCount).toBe(0);
    expect(emptyReport.assigneeWorkloads).toEqual([]);
    expect(emptyReport.targetComparison.status).toBe("unset");

    expect(parseTargetDurationSeconds("")).toBeNull();
    expect(parseTargetDurationSeconds("0")).toBeNull();
    expect(parseTargetDurationSeconds("-5")).toBeNull();
    expect(parseTargetDurationSeconds("NaN")).toBeNull();
    expect(parseTargetDurationSeconds(Number.NaN)).toBeNull();
    expect(parseTargetDurationSeconds(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseTargetDurationSeconds(0)).toBeNull();
    expect(parseTargetDurationSeconds("15.5")).toBe(15.5);

    const exactReport = computeProductionProgressReport({
      cuts: makeRichTestDataset().cuts,
      annotations: [],
      fps: 30,
      targetDurationSeconds: 15,
    });
    expect(exactReport.targetComparison.status).toBe("match");
    expect(exactReport.targetComparison.diffSeconds).toBe(0);

    const overReport = computeProductionProgressReport({
      cuts: makeRichTestDataset().cuts,
      annotations: [],
      fps: 30,
      targetDurationSeconds: 10,
    });
    expect(overReport.targetComparison.status).toBe("over");
    expect(overReport.targetComparison.diffSeconds).toBe(5);

    const emptyCsv = exportProductionProgressToCsv(emptyReport);
    expect(parseRfc4180Csv(emptyCsv)).toHaveLength(1);
    const emptyMd = exportProductionProgressToMarkdown(emptyReport);
    expect(emptyMd).not.toContain("NaN");
    expect(emptyMd).not.toContain("Infinity");
    expect(emptyMd).toContain("登録されているカットはありません。");

    const markup = renderToStaticMarkup(
      createElement(ProductionProgressDashboardPanel, {
        projectId: "empty-test",
        cuts: [],
        annotations: [],
        fps: 30,
        onJumpToCutEditor: () => {},
        onJumpToCutReview: () => {},
      }),
    );
    expect(markup).not.toContain("NaN");
    expect(markup).not.toContain("Infinity");
    expect(markup).toContain("登録されているカットがありません。");
  });

  it("RFC4180 CSV と Markdown チェックシートが特殊文字を崩さず、集計一致・内部ID非露出を守る", () => {
    const { cuts, annotations } = makeRichTestDataset();
    const report = computeProductionProgressReport({
      cuts,
      annotations,
      fps: 30,
      targetDurationSeconds: 12,
    });

    const csv = exportProductionProgressToCsv(report);
    const parsed = parseRfc4180Csv(csv);
    expect(parsed).toHaveLength(report.totalCuts + 1);
    expect(parsed[0]).toHaveLength(12);
    // C-002 contains comma, quotes, pipe, and newline — must survive round-trip intact
    expect(parsed[2][1]).toBe("C-002");
    expect(parsed[2][2]).toBe('街角, "夕暮れ" | 改行\nテスト');
    expect(parsed[2][10]).toBe('「待って、今行くから」\n"本当に？" | 確認');
    expect(csv).not.toMatch(INTERNAL_ID_PATTERN);

    const md = exportProductionProgressToMarkdown(report);
    expect(md).toContain("# 制作進捗・納品チェックシート");
    expect(md).toContain(`| 全カット数 | ${report.totalCuts} カット |`);
    expect(md).toContain(
      `| 承認済み | ${report.approvedCount} / ${report.totalCuts} カット (${report.approvalRatePercent.toFixed(1)}%) |`,
    );
    expect(md).toContain(
      `| 本番素材差し替え | ${report.finalizedCount} / ${report.totalCuts} カット (${report.finalizedRatePercent.toFixed(1)}%) |`,
    );
    expect(md).toContain(UNASSIGNED_ASSIGNEE_LABEL);
    // Markdown table pipe escape check
    expect(md).toContain('街角, "夕暮れ" \\| 改行 テスト');
    const c002MdLine = md.split("\n").find((line) => line.startsWith("| 2 | C-002 |"));
    expect(c002MdLine).toBeDefined();
    // Unescaped pipe count for 9 columns must remain exactly 10
    const unescapedPipes = (c002MdLine ?? "").replaceAll("\\|", "").match(/\|/g) ?? [];
    expect(unescapedPipes).toHaveLength(10);
    expect(md).not.toMatch(INTERNAL_ID_PATTERN);

    // レンダリングされた可視テキストにも内部 ID 断片が一切露出しない
    const markup = renderToStaticMarkup(
      createElement(ProductionProgressDashboardPanel, {
        projectId: "id-leak-test",
        cuts,
        annotations,
        fps: 30,
        onJumpToCutEditor: () => {},
        onJumpToCutReview: () => {},
      }),
    );
    const visibleText = stripHtmlTags(markup);
    expect(visibleText).not.toMatch(INTERNAL_ID_PATTERN);
    expect(visibleText).toContain("25.0%");
    expect(visibleText).toContain(UNASSIGNED_ASSIGNEE_LABEL);
    expect(visibleText).toContain("編集へ移動");
    expect(visibleText).toContain("版比較へ移動");
  });

  it("新規ダッシュボード UI に直書き hex 色および Tailwind 固定パレットカラーが含まれない", () => {
    const panelPath = resolve(
      process.cwd(),
      "src/features/storyboard/ProductionProgressDashboardPanel.tsx",
    );
    const source = readFileSync(panelPath, "utf8");
    expect(source.match(HEX_COLOR_CLASS_PATTERN)).toBeNull();
    expect(source.match(TAILWIND_PALETTE_CLASS_PATTERN)).toBeNull();
  });
});
