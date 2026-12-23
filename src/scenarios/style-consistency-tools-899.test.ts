import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { StyleConsistencyPanel } from "../features/library/StyleConsistencyPanel";
import {
  applyStyleConsistencyImport,
  CSV_UTF8_BOM,
  escapeCsvCell,
  exportStyleConsistencyCsv,
  exportStyleConsistencyJson,
  exportStyleConsistencyMarkdown,
  filterStyleScenes,
  STYLE_CONSISTENCY_PACK_SCHEMA,
} from "../features/library/styleConsistencyExport";
import {
  getStyleConsistencyState,
  styleConsistencyActions,
} from "../features/library/styleConsistencyStore";

const ROOT = path.resolve(__dirname, "../..");

describe("Issue #899: 見本統一・整合性評価の文字・無効表示統一・場面検索・専用履歴・検品表3形式共有シナリオ", () => {
  beforeEach(() => {
    styleConsistencyActions.resetStore();
  });

  it("シナリオ 1: 極小文字（text-[9px]/text-[9.5px]）・disabled:opacity-*・hover:opacity-*・裸 hover:brightness-* がゼロである", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "src/features/library/StyleConsistencyPanel.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/text-\[(?:[0-9](?:\.\d+)?px)\]/);
    expect(src).not.toMatch(/disabled:opacity-\d+/);
    expect(src).not.toMatch(/hover:opacity-/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/\bbg-\[#[0-9a-fA-F]{3,8}\]/);
    expect(src).not.toMatch(/\btext-\[#[0-9a-fA-F]{3,8}\]/);
    expect(src).not.toContain("text-white");
    expect((src.match(/重複時:/g) ?? []).length).toBe(1);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(0);
  });

  it("シナリオ 2: 場面検索と状態フィルタ（すべて・採用済み・未採用・例外あり）および件数表示が正確に動作する", () => {
    const st = getStyleConsistencyState();
    const scenes = st.document.scenes;
    expect(scenes.length).toBeGreaterThanOrEqual(2);

    // 1つ採用済みにする
    styleConsistencyActions.adoptScene({
      sceneKey: scenes[0].sceneKey,
      reason: "光量一致を確認",
    });
    const updatedScenes = getStyleConsistencyState().document.scenes;

    expect(filterStyleScenes(updatedScenes, "", "all")).toHaveLength(updatedScenes.length);
    expect(filterStyleScenes(updatedScenes, "", "adopted").map((s) => s.sceneKey)).toEqual([
      scenes[0].sceneKey,
    ]);
    expect(
      filterStyleScenes(updatedScenes, "", "pending").every(
        (s) => s.adoptionState.status !== "adopted",
      ),
    ).toBe(true);
    expect(
      filterStyleScenes(updatedScenes, "", "has_exceptions").every(
        (s) => s.cutExceptions.length > 0,
      ),
    ).toBe(true);
    expect(filterStyleScenes(updatedScenes, "光量一致", "all").map((s) => s.sceneKey)).toEqual([
      scenes[0].sceneKey,
    ]);
    expect(filterStyleScenes(updatedScenes, "存在しない場面_xyz", "all")).toHaveLength(0);
  });

  it("シナリオ 3: 検品レポート3形式書出（MD/CSV［UTF-8 BOM・数式防御］/JSON）で内部識別子が一切露出しない", () => {
    const doc = getStyleConsistencyState().document;
    expect(escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeCsvCell("+1")).toBe("'+1");
    expect(escapeCsvCell("-2")).toBe("'-2");
    expect(escapeCsvCell("@evil")).toBe("'@evil");
    expect(escapeCsvCell("\tlead")).toBe("'\tlead");

    const dirtyDoc = {
      ...doc,
      scenes: doc.scenes.map((sc, i) =>
        i === 0
          ? {
              ...sc,
              adoptionState: {
                ...sc.adoptionState,
                adoptionReason: '=HYPERLINK("https://evil.example","罠")|"引用"',
              },
            }
          : sc,
      ),
    };

    const md = exportStyleConsistencyMarkdown(dirtyDoc, dirtyDoc.scenes);
    const csv = exportStyleConsistencyCsv(dirtyDoc, dirtyDoc.scenes);
    const json = exportStyleConsistencyJson(dirtyDoc, dirtyDoc.scenes);

    expect(md).toContain(
      "| 場面 | 対象 | 採否 | 理由 | 例外数 | 顔・造形 | 衣装・外装 | 色調・配色 | 背景・配置 |",
    );
    expect(md).toContain("\\|");
    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(csv).toContain("'=HYPERLINK");

    const parsed = JSON.parse(json);
    expect(parsed.schema).toBe(STYLE_CONSISTENCY_PACK_SCHEMA);
    expect(Array.isArray(parsed.scenes)).toBe(true);

    for (const [label, out] of [
      ["Markdown", md],
      ["CSV", csv],
      ["JSON", json],
    ] as const) {
      expect(out, `${label} must not leak sceneKey`).not.toContain(dirtyDoc.scenes[0].sceneKey);
      expect(out, `${label} must not leak id keys`).not.toMatch(
        /"(?:sceneKey|candidateId|itemId|recordId|bibleEntryId|castingClipId|id)"/,
      );
      expect(out, `${label} must not leak internal prefixes`).not.toMatch(
        /\b(?:wb_|asset_|lib_|cut_|cand_|ref_|eval_|scene_)[a-z0-9_]+/i,
      );
    }
  });

  it("シナリオ 4: JSON 共有読込で重複3方針・原画保護維持・数値/列挙/制御文字サニタイズ・破損防御・UI描画が動作する", () => {
    const doc = getStyleConsistencyState().document;
    const firstScene = doc.scenes[0];

    const dirtyPack = JSON.stringify({
      schema: STYLE_CONSISTENCY_PACK_SCHEMA,
      scenes: [
        {
          sceneTitle: firstScene.sceneTitle,
          adoptionReason: "更新後理由\u0007",
          aspectChecks: {
            face_form: { verdict: "invalid_verdict", note: "補正テスト\u001b" },
            costume_package: { verdict: "match", note: "衣装一致" },
            color_palette: { verdict: "match", note: "配色一致" },
            background_placement: { verdict: "match", note: "配置一致" },
          },
        },
        {
          sceneTitle: "新規広告バリエーション",
          subjectName: "商品サンプル",
          category: "product_variant_ad",
          adoptionReason: "新規追加メモ",
          aspectChecks: {},
        },
      ],
      evaluationRecords: [
        {
          category: "unknown_cat",
          sceneTitle: "評価テスト場面",
          licenseStatus: "bad_license",
          baselinePrepMinutes: -10,
          assistedPrepMinutes: 12.6,
          baselineReworkMinutes: 30,
          assistedReworkMinutes: 10,
          baselineMissedIssues: 2,
          assistedMissedIssues: 0,
          baselineFalsePositives: 1,
          assistedFalsePositives: 0,
          memo: "メモ\u0000",
        },
      ],
    });

    // 1) skip
    const skipRes = applyStyleConsistencyImport(doc, dirtyPack, "skip");
    expect(skipRes.error).toBeNull();
    expect(skipRes.addedCount).toBe(2); // scene 1 + eval 1
    expect(skipRes.skippedCount).toBe(1);
    expect(skipRes.adjustedCount).toBeGreaterThan(0);
    const addedEval = skipRes.nextDocument.evaluationRecords.find(
      (r) => r.sceneTitle === "評価テスト場面",
    );
    expect(addedEval?.baselinePrepMinutes).toBe(0);
    expect(addedEval?.assistedPrepMinutes).toBe(13);
    expect(addedEval?.licenseStatus).toBe("licensed");
    expect(addedEval?.memo).toBe("メモ");

    // 2) overwrite: 原画 protectionLevel / referenceAsset は絶対に上書きしない
    const owRes = applyStyleConsistencyImport(doc, dirtyPack, "overwrite");
    expect(owRes.error).toBeNull();
    expect(owRes.overwrittenCount).toBe(1);
    expect(owRes.nextDocument.scenes[0].referenceAsset).toEqual(firstScene.referenceAsset);
    expect(owRes.nextDocument.scenes[0].aspectChecks.face_form.verdict).toBe("unreviewed");
    expect(owRes.nextDocument.scenes[0].aspectChecks.face_form.note).toBe("補正テスト");
    expect(owRes.nextDocument.scenes[0].adoptionState.adoptionReason).toBe("更新後理由");

    // 3) rename
    const renRes = applyStyleConsistencyImport(doc, dirtyPack, "rename");
    expect(renRes.error).toBeNull();
    expect(renRes.renamedCount).toBe(1);
    expect(renRes.nextDocument.scenes.some((s) => s.sceneTitle.endsWith(" (2)"))).toBe(true);

    // 4) 破損 JSON / 非対応スキーマ防御
    expect(applyStyleConsistencyImport(doc, "{bad", "skip").error).not.toBeNull();
    expect(
      applyStyleConsistencyImport(doc, JSON.stringify({ schema: "bad.v9" }), "skip").error,
    ).not.toBeNull();
    expect(applyStyleConsistencyImport(doc, "   ", "skip").error).not.toBeNull();

    // UI render check
    const html = renderToStaticMarkup(createElement(StyleConsistencyPanel, {}));
    expect(html).toContain('data-testid="style-undo-btn"');
    expect(html).toContain('data-testid="style-redo-btn"');
    expect(html).toContain('data-testid="style-exchange-toggle-btn"');
    expect(html).toContain('data-testid="style-scene-filter-bar"');
    expect(html).toContain('data-testid="style-scene-search-input"');
    expect(html).toContain('data-testid="style-scene-filter-count"');
  });
});
