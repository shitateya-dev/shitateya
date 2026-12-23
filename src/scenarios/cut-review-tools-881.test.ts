import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CutReviewComparePanel } from "../features/storyboard/CutReviewComparePanel";
import {
  type CutReviewAnnotation,
  createDefaultSharedReferenceMaster,
} from "../features/storyboard/cutReviewEngine";
import {
  CSV_UTF8_BOM,
  CUT_REVIEW_PACK_SCHEMA,
  escapeCsvCell,
  exportCutReviewCsv,
  exportCutReviewJson,
  exportCutReviewMarkdown,
  filterAnnotationsBySearch,
  planCutReviewImport,
} from "../features/storyboard/cutReviewExport";
import { createDefaultStoryboardCuts } from "../features/storyboard/storyboardEngine";

const ROOT = path.resolve(__dirname, "../..");

function makeSampleAnnotations(): {
  cuts: ReturnType<typeof createDefaultStoryboardCuts>;
  annotations: CutReviewAnnotation[];
} {
  const cuts = createDefaultStoryboardCuts();
  const c0 = cuts[0];
  const c1 = cuts[1] ?? cuts[0];
  const annotations: CutReviewAnnotation[] = [
    {
      annotationId: "ann_secret_1",
      cutId: c0.cutId,
      localFrameIndex: 12,
      targetVersionId: c0.activeVersionId,
      locationPin: { x: 0.42, y: 0.38 },
      markup: { kind: "box", x: 0.3, y: 0.25, w: 0.2, h: 0.22 },
      assignee: "作画・佐藤",
      status: "open",
      instruction: '=SUM(1,2) 目線を少し右へ修正|"引用"',
      replies: [
        {
          replyId: "rep_secret_1",
          author: "演出・鈴木",
          body: "背景の看板反射も合わせて調整",
          createdAt: "2026-12-23T01:00:00.000Z",
        },
      ],
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T01:00:00.000Z",
    },
    {
      annotationId: "ann_secret_2",
      cutId: c1.cutId,
      localFrameIndex: 5,
      targetVersionId: c1.activeVersionId,
      locationPin: { x: 0.7, y: 0.6 },
      assignee: "仕上げ・高橋",
      status: "resolved",
      instruction: "影の色温度を少し暖かく",
      replies: [],
      createdAt: "2026-12-23T00:30:00.000Z",
      updatedAt: "2026-12-23T02:00:00.000Z",
    },
  ];
  return { cuts, annotations };
}

describe("Issue #881: 絵コンテ版比較・修正指示の検索・専用履歴・リテイク表3形式書出共有・配色統一シナリオ", () => {
  it("シナリオ 1: 指示本文・返信本文・担当者・カットコード・版ラベルを対象とした語句検索が動作する", () => {
    const { cuts, annotations } = makeSampleAnnotations();

    expect(filterAnnotationsBySearch(annotations, cuts, "")).toHaveLength(2);
    expect(
      filterAnnotationsBySearch(annotations, cuts, "看板反射").map((a) => a.annotationId),
    ).toEqual(["ann_secret_1"]);
    expect(
      filterAnnotationsBySearch(annotations, cuts, "仕上げ").map((a) => a.annotationId),
    ).toEqual(["ann_secret_2"]);
    expect(
      filterAnnotationsBySearch(annotations, cuts, cuts[0].cutCode.toLowerCase()).map(
        (a) => a.annotationId,
      ),
    ).toContain("ann_secret_1");
    expect(filterAnnotationsBySearch(annotations, cuts, "該当なし_xyz")).toHaveLength(0);
  });

  it("シナリオ 2: リテイク表3形式書出（MD/CSV［UTF-8 BOM・数式防御］/JSON）で内部IDが一切露出しない", () => {
    const { cuts, annotations } = makeSampleAnnotations();
    expect(escapeCsvCell("=CMD()")).toBe("'=CMD()");
    expect(escapeCsvCell("+1")).toBe("'+1");
    expect(escapeCsvCell("-2")).toBe("'-2");
    expect(escapeCsvCell("@sum")).toBe("'@sum");
    expect(escapeCsvCell("\tx")).toBe("'\tx");

    const md = exportCutReviewMarkdown(annotations, cuts, 30);
    const csv = exportCutReviewCsv(annotations, cuts, 30);
    const json = exportCutReviewJson(annotations, cuts, 30);

    expect(md).toContain("| # | カット | 版 | コマ | 状態 | 担当者 | 位置 | 指示内容 | 返信 |");
    expect(md).toContain('\\"引用\\"'.replace(/\\"/g, '"'));
    expect(md).toContain("\\|");
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv).toContain("'=SUM(1,2)");

    const parsed = JSON.parse(json);
    expect(parsed.schema).toBe(CUT_REVIEW_PACK_SCHEMA);
    expect(parsed.annotations).toHaveLength(2);

    for (const [label, output] of [
      ["Markdown", md],
      ["CSV", csv],
      ["JSON", json],
    ] as const) {
      expect(output, `${label} must not leak annotationId`).not.toContain("ann_secret_");
      expect(output, `${label} must not leak replyId`).not.toContain("rep_secret_");
      expect(output, `${label} must not leak cutId`).not.toContain(cuts[0].cutId);
      expect(output, `${label} must not leak versionId`).not.toContain(cuts[0].activeVersionId);
      expect(output, `${label} must not leak id keys`).not.toMatch(
        /"(?:annotationId|replyId|cutId|versionId|id)"/,
      );
    }
  });

  it("シナリオ 3: JSON 共有読込で重複3方針・座標/コマ/列挙サニタイズ・制御文字除去・破損防御が動作する", () => {
    const { cuts, annotations } = makeSampleAnnotations();
    const dirtyPack = JSON.stringify({
      schema: CUT_REVIEW_PACK_SCHEMA,
      fps: 30,
      annotations: [
        {
          cutCode: cuts[0].cutCode,
          versionLabel: "v999_unknown",
          localFrameIndex: annotations[0].localFrameIndex,
          pinX: 1.8,
          pinY: -0.4,
          status: "bad_status",
          assignee: annotations[0].assignee,
          instruction: annotations[0].instruction,
          replies: [{ author: "進行", body: "再確認済み\u0007" }],
        },
        {
          cutCode: cuts[1].cutCode,
          versionLabel: "v1",
          localFrameIndex: 99999,
          pinX: 0.25,
          pinY: 0.75,
          status: "in_progress",
          assignee: "背景・田中\u001b",
          instruction: "遠景の雲を少し薄く",
          replies: [],
        },
      ],
    });

    // 1) skip
    const skipPlan = planCutReviewImport(annotations, cuts, 30, dirtyPack, "skip");
    expect(skipPlan.error).toBeNull();
    expect(skipPlan.addedCount).toBe(1);
    expect(skipPlan.skippedCount).toBe(1);
    expect(skipPlan.adjustedCount).toBeGreaterThan(0);
    const addedItem = skipPlan.actions[0];
    expect(addedItem.kind).toBe("add");
    if (addedItem.kind === "add") {
      expect(addedItem.localFrameIndex).toBeGreaterThan(0);
      expect(addedItem.localFrameIndex).toBeLessThan(99999);
      expect(addedItem.assignee).toBe("背景・田中");
      expect(addedItem.status).toBe("in_progress");
    }

    // 2) overwrite
    const owPlan = planCutReviewImport(annotations, cuts, 30, dirtyPack, "overwrite");
    expect(owPlan.error).toBeNull();
    expect(owPlan.overwrittenCount).toBe(1);
    const owAction = owPlan.actions.find((a) => a.kind === "overwrite");
    expect(owAction).toBeDefined();
    if (owAction && owAction.kind === "overwrite") {
      expect(owAction.existingAnnotationId).toBe("ann_secret_1");
      expect(owAction.status).toBe("open");
      expect(owAction.replies[0]?.body).toBe("再確認済み");
    }

    // 3) rename
    const renPlan = planCutReviewImport(annotations, cuts, 30, dirtyPack, "rename");
    expect(renPlan.error).toBeNull();
    expect(renPlan.renamedCount).toBe(1);
    expect(renPlan.actions.some((a) => a.kind === "add" && a.instruction.endsWith(" (2)"))).toBe(
      true,
    );

    // 4) broken JSON / bad schema / empty
    expect(planCutReviewImport(annotations, cuts, 30, "{bad", "skip").error).not.toBeNull();
    expect(
      planCutReviewImport(annotations, cuts, 30, JSON.stringify({ schema: "wrong.v1" }), "skip")
        .error,
    ).not.toBeNull();
    expect(planCutReviewImport(annotations, cuts, 30, "   ", "skip").error).not.toBeNull();
  });

  it("シナリオ 4: パネル描画・裸 hover:brightness 5箇所解消・固定色解消・disabled:opacity ゼロ・重複時単一ラベルを確認する", () => {
    const { cuts, annotations } = makeSampleAnnotations();
    const html = renderToStaticMarkup(
      createElement(CutReviewComparePanel, {
        cuts,
        selectedCutId: cuts[0].cutId,
        playheadMs: 0,
        fps: 30,
        annotations,
        sharedReferenceMaster: createDefaultSharedReferenceMaster(),
        onSelectCut: () => {},
        onSetPlayheadMs: () => {},
        onRegisterCutVersion: () => null,
        onAdoptCutVersion: () => {},
        onRollbackCutVersion: () => {},
        onSetCutVersionStatus: () => {},
        onAddAnnotation: () => null,
        onEditAnnotationInstruction: () => true,
        onAddAnnotationReply: () => null,
        onSetAnnotationStatus: () => {},
        onRemoveAnnotation: () => {},
        onJumpToAnnotation: () => null,
      }),
    );

    expect(html).toContain('data-testid="review-search-input"');
    expect(html).toContain('data-testid="review-filter-count"');
    expect(html).toContain('data-testid="review-filter-clear-btn"');
    expect(html).toContain('data-testid="review-undo-btn"');
    expect(html).toContain('data-testid="review-redo-btn"');
    expect(html).toContain('data-testid="review-exchange-toggle-btn"');

    const src = fs.readFileSync(
      path.join(ROOT, "src/features/storyboard/CutReviewComparePanel.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/disabled:opacity-\d+/);
    expect(src).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?px)\]/);
    expect(src).not.toContain("text-white");
    expect(src).not.toContain("border-white");
    expect(src).not.toContain("bg-black/75");
    expect(src).toContain("idAliasMapRef");
    expect((src.match(/重複時:/g) ?? []).length).toBe(1);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(0);
  });
});
