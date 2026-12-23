import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import {
  InbetweenEvalStudioModal,
  InbetweenFrameCanvasSvg,
  InbetweenSplitCompareStage,
} from "../features/photo/InbetweenEvalStudioModal";
import {
  applyCandidateFrameEdit,
  createDefaultInbetweenProjectState,
  setCandidateFrameDecision,
} from "../features/photo/inbetweenEvalEngine";
import {
  buildInbetweenReportPack,
  CSV_UTF8_BOM,
  captureInbetweenUndoSnapshot,
  escapeCsvCell,
  exportInbetweenCsv,
  exportInbetweenJson,
  exportInbetweenMarkdown,
  filterInbetweenFrames,
  formatInbetweenImportSummary,
  INBETWEEN_MAX_HISTORY,
  INBETWEEN_REPORT_FORMAT,
  INBETWEEN_REPORT_VERSION,
  INBETWEEN_SAVED_REPORTS_STORAGE_KEY,
  inbetweenUndoSignature,
  loadSavedInbetweenReports,
  planInbetweenReportImport,
  pushInbetweenUndoHistory,
  saveInbetweenReports,
} from "../features/photo/inbetweenEvalExport";
import { inbetweenEvalActions } from "../features/photo/inbetweenEvalStore";

const MODAL_PATH = resolve(__dirname, "../features/photo/InbetweenEvalStudioModal.tsx");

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

describe("Issue #884: 中割り補間評価スタジオの配色整合・状態絞り込み・専用履歴・3形式レポート共有", () => {
  beforeEach(() => {
    inbetweenEvalActions.resetAllForTest(true);
  });

  it("シナリオ 1: 比較見出し帯・分割線のライト専用固定色と裸 hover:brightness- が解消され、禁則クラスゼロ", () => {
    const src = readFileSync(MODAL_PATH, "utf-8");

    // 固定色解消
    expect(src).not.toContain("border-slate-200");
    expect(src).not.toContain("bg-slate-100/95");
    expect(src).not.toContain("text-slate-800");
    expect(src).not.toContain("text-slate-600");
    expect(src).not.toContain("bg-blue-600");

    // 裸 hover:brightness-* が残っていないこと（enabled: 付きのみ許可）
    const bareBrightness = src.match(/(?<![a-z]:)hover:brightness-\d+/g) ?? [];
    expect(bareBrightness).toEqual([]);

    // ux-v21-polish-630 禁則遵守
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(src).not.toContain("disabled:opacity-");

    // 並置比較・分割比較ヘッダーが CSS 変数トークンで SSR 描画される
    const frameHtml = renderToStaticMarkup(
      createElement(InbetweenFrameCanvasSvg, {
        strokes: [],
        labelJa: "手描き版（基準）",
        subLabelJa: "F1 / 24fps",
        testId: "test-frame",
      }),
    );
    expect(frameHtml).toContain("bg-[var(--bg-surface)]");
    expect(frameHtml).toContain("text-[var(--text-primary)]");
    expect(frameHtml).not.toContain("bg-slate-100");

    const splitHtml = renderToStaticMarkup(
      createElement(InbetweenSplitCompareStage, {
        handDrawnStrokes: [],
        candidateStrokes: [],
        anomalies: [],
        showAnomalies: true,
        splitPercent: 50,
        frameSummaryJa: "コマ 1・24fps",
      }),
    );
    expect(splitHtml).toContain("bg-[var(--bg-surface)]");
    expect(splitHtml).toContain("bg-[var(--accent-focus)]");
    expect(splitHtml).not.toContain("bg-blue-600");

    // 初期描画で 重複時 ラベルは 0 件（ドロワー閉時）
    const modalHtml = renderToStaticMarkup(
      createElement(InbetweenEvalStudioModal, {
        open: true,
        projectId: "proj-884",
        onClose: () => {},
      }),
    );
    expect(modalHtml).toContain("inbetween-filter-bar");
    expect(modalHtml).toContain("inbetween-undo-btn");
    expect(modalHtml).toContain("inbetween-redo-btn");
    expect(modalHtml).not.toContain("disabled:opacity-");

    const reportTabHtml = renderToStaticMarkup(
      createElement(InbetweenEvalStudioModal, {
        open: true,
        projectId: "proj-884",
        initialRightTab: "report",
        onClose: () => {},
      }),
    );
    expect(reportTabHtml).toContain("inbetween-export-format-markdown");
    expect(reportTabHtml).toContain("inbetween-export-format-csv");
    expect(reportTabHtml).toContain("inbetween-export-format-json");
    expect((reportTabHtml.match(/重複時/g) ?? []).length).toBe(1);
  });

  it("シナリオ 2: コマ列の状態絞り込み（すべて／不整合あり／未判定／採用／不採用）が正確に動作する", () => {
    let project = createDefaultInbetweenProjectState();
    const sc = project.scenes.turnaround;
    const inbetweenSlots = sc.frames.filter((f) => f.role === "inbetween");
    expect(inbetweenSlots.length).toBeGreaterThan(2);

    const firstSlot = inbetweenSlots[0];
    const secondSlot = inbetweenSlots[1];
    expect(firstSlot).toBeDefined();
    expect(secondSlot).toBeDefined();
    if (!firstSlot || !secondSlot) return;
    const firstIdx = firstSlot.frameIndex;
    const secondIdx = secondSlot.frameIndex;

    const adoptedRes = setCandidateFrameDecision(sc, firstIdx, "adopted");
    expect(adoptedRes.ok).toBe(true);
    if (!adoptedRes.ok) return;
    const rejectedRes = setCandidateFrameDecision(adoptedRes.scene, secondIdx, "rejected");
    expect(rejectedRes.ok).toBe(true);
    if (!rejectedRes.ok) return;
    project = {
      ...project,
      scenes: { ...project.scenes, turnaround: rejectedRes.scene },
    };

    const frames = project.scenes.turnaround.frames;
    expect(filterInbetweenFrames(frames, "all")).toHaveLength(frames.length);
    expect(filterInbetweenFrames(frames, "adopted").map((f) => f.frameIndex)).toEqual([firstIdx]);
    expect(filterInbetweenFrames(frames, "rejected").map((f) => f.frameIndex)).toEqual([secondIdx]);
    const pending = filterInbetweenFrames(frames, "pending");
    expect(
      pending.every((f) => f.role === "inbetween" && f.candidate?.decision === "pending"),
    ).toBe(true);
    const anomalies = filterInbetweenFrames(frames, "anomaly");
    expect(
      anomalies.every((f) => f.candidate?.currentAnomalies.some((a) => !a.resolved) ?? false),
    ).toBe(true);
    expect(anomalies.length).toBeGreaterThan(0);
  });

  it("シナリオ 3: 専用 Undo/Redo スナップショットの上限 50 段・差分シグネチャ・往復復元", () => {
    const project = createDefaultInbetweenProjectState();
    const baseScene = project.scenes.turnaround;
    const snap0 = captureInbetweenUndoSnapshot(baseScene);

    const targetIdx = baseScene.frames.find((f) => f.role === "inbetween")?.frameIndex ?? 1;
    const edited = applyCandidateFrameEdit(baseScene, targetIdx, {
      contourCorrection: 0.8,
      occlusionFixed: true,
      noteJa: "頬ライン修正",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;

    const snap1 = captureInbetweenUndoSnapshot(edited.scene);
    expect(inbetweenUndoSignature(snap0)).not.toBe(inbetweenUndoSignature(snap1));

    let past: ReturnType<typeof captureInbetweenUndoSnapshot>[] = [];
    for (let i = 0; i < 65; i += 1) {
      past = pushInbetweenUndoHistory(past, snap0, INBETWEEN_MAX_HISTORY);
    }
    expect(past).toHaveLength(50);

    // 破損した保存スナップショットからも安全復旧
    const mem = createMemoryStorage();
    mem.setItem(INBETWEEN_SAVED_REPORTS_STORAGE_KEY, "{broken-json");
    expect(loadSavedInbetweenReports(mem)).toEqual([]);
    saveInbetweenReports(
      [
        {
          titleJa: "第1版",
          sceneCount: 3,
          adoptedCount: 2,
          rejectedCount: 1,
          editedCount: 1,
          unresolvedCount: 0,
          savedAtIso: "2026-12-23 16:00",
        },
      ],
      mem,
    );
    expect(loadSavedInbetweenReports(mem)).toHaveLength(1);
  });

  it("シナリオ 4: 3 形式書き出し（内部 ID 非露出・CSV BOM＋数式防御）と JSON 読込（重複 3 方針・サニタイズ・原画/止め保護・破損防御）", () => {
    const project = createDefaultInbetweenProjectState();
    const sc = project.scenes.turnaround;
    const targetFrame = sc.frames.find((f) => f.role === "inbetween");
    const keyFrame = sc.frames.find((f) => f.role === "key");
    expect(targetFrame).toBeDefined();
    expect(keyFrame).toBeDefined();
    if (!targetFrame || !keyFrame) return;

    const edited = applyCandidateFrameEdit(sc, targetFrame.frameIndex, {
      contourCorrection: 0.7,
      noteJa: '=CMD|"a,b"@risk',
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const decided = setCandidateFrameDecision(edited.scene, targetFrame.frameIndex, "adopted");
    expect(decided.ok).toBe(true);
    if (!decided.ok) return;
    const updatedProject = {
      ...project,
      scenes: { ...project.scenes, turnaround: decided.scene },
    };

    // 3 形式書出と内部識別子非露出
    const md = exportInbetweenMarkdown(updatedProject, "検証レポート");
    const csv = exportInbetweenCsv(updatedProject, "検証レポート");
    const json = exportInbetweenJson(updatedProject, "検証レポート");

    expect(csv.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell('=CMD|"a,b"@risk')).toBe(`"'=CMD|""a,b""@risk"`);
    expect(csv).toContain(`"'=CMD|""a,b""@risk"`);

    for (const out of [md, csv, json]) {
      expect(out).not.toContain("fixedBaselineDigest");
      expect(out).not.toContain("strokeKey");
      expect(out).not.toContain("projectId");
      expect(out).not.toContain("entryId");
      expect(out).not.toContain("versionId");
    }

    // 破損 JSON / 未対応形式 / 空入力
    expect(planInbetweenReportImport("", updatedProject, [], "skip").ok).toBe(false);
    expect(planInbetweenReportImport("{bad", updatedProject, [], "skip").ok).toBe(false);
    expect(
      planInbetweenReportImport(
        JSON.stringify({ format: "unknown", version: 99, scenes: [] }),
        updatedProject,
        [],
        "skip",
      ).ok,
    ).toBe(false);

    // 範囲外数値・制御文字・原画保護を含むパックを準備
    const pack = buildInbetweenReportPack(updatedProject, "検証レポート");
    const firstScene = pack.scenes[0];
    expect(firstScene).toBeDefined();
    if (!firstScene) return;
    const tampered = {
      format: INBETWEEN_REPORT_FORMAT,
      version: INBETWEEN_REPORT_VERSION,
      titleJa: "検証レポート\u0007",
      scenes: [
        {
          ...firstScene,
          frames: [
            {
              frameNumber: keyFrame.frameNumber,
              role: "inbetween", // 原画を偽装して上書きを試みる負の検証
              labelJa: "偽装原画",
              decision: "rejected",
              edited: true,
              contourCorrection: 99,
              occlusionFixed: true,
              offsetX: -5,
              offsetY: 5,
              noteJa: "攻撃\u0000メモ",
              anomalyKinds: [],
              unresolvedAnomalyCount: 0,
            },
            {
              frameNumber: targetFrame.frameNumber,
              role: "inbetween",
              labelJa: targetFrame.displayLabelJa,
              decision: "rejected",
              edited: true,
              contourCorrection: 5,
              occlusionFixed: true,
              offsetX: 0.9,
              offsetY: -0.9,
              noteJa: "上書き確認\u0008",
              anomalyKinds: [],
              unresolvedAnomalyCount: 0,
            },
          ],
        },
      ],
    };

    const existingSaved = [
      {
        titleJa: "検証レポート",
        sceneCount: 1,
        adoptedCount: 1,
        rejectedCount: 0,
        editedCount: 1,
        unresolvedCount: 0,
        savedAtIso: "2026-12-23 15:00",
      },
    ];

    // 1. skip: 既存編集済みコマを保護し、原画も保護
    const skipRes = planInbetweenReportImport(
      JSON.stringify(tampered),
      updatedProject,
      existingSaved,
      "skip",
    );
    expect(skipRes.ok).toBe(true);
    if (!skipRes.ok) return;
    expect(skipRes.stats.skipped).toBeGreaterThanOrEqual(1);
    expect(skipRes.stats.protectedFrames).toBe(1);
    expect(skipRes.stats.sanitizedCount).toBeGreaterThan(0);
    expect(skipRes.stats.savedReportAction).toBe("skipped");

    // 2. overwrite: 中割りは丸め付き上書き・原画は不変保護
    const owRes = planInbetweenReportImport(
      JSON.stringify(tampered),
      updatedProject,
      existingSaved,
      "overwrite",
    );
    expect(owRes.ok).toBe(true);
    if (!owRes.ok) return;
    expect(owRes.stats.overwritten).toBe(1);
    expect(owRes.stats.protectedFrames).toBe(1);
    expect(owRes.stats.savedReportAction).toBe("overwritten");
    const targetAction = owRes.frameActions.find((a) => a.frameIndex === targetFrame.frameIndex);
    expect(targetAction?.contourCorrection).toBe(1);
    expect(targetAction?.offsetX).toBe(0.08);
    expect(targetAction?.offsetY).toBe(-0.08);
    expect(targetAction?.noteJa).toBe("上書き確認");
    expect(owRes.frameActions.some((a) => a.frameIndex === keyFrame.frameIndex)).toBe(false);

    // 3. rename: 別名追加で保存し既存コマ状態を保護
    const rnRes = planInbetweenReportImport(
      JSON.stringify(tampered),
      updatedProject,
      existingSaved,
      "rename",
    );
    expect(rnRes.ok).toBe(true);
    if (!rnRes.ok) return;
    expect(rnRes.stats.savedReportAction).toBe("renamed");
    expect(rnRes.stats.savedTitleJa).toBe("検証レポート（別名 2）");
    expect(rnRes.frameActions).toHaveLength(0);
    expect(formatInbetweenImportSummary(rnRes.stats)).toContain("別名保存");
  });
});
