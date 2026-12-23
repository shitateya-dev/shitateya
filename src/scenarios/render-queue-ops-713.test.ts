import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RenderQueuePanel } from "../features/topbar/RenderQueuePanel";
import { createPresetRenderJob, type RenderQueueJob } from "../features/topbar/renderQueueEngine";
import {
  batchDuplicateJobs,
  batchRemoveJobs,
  batchUpdateJobsFormat,
  batchUpdateJobsPreset,
  computeStatusFilterCounts,
  exportRenderQueueManifestCsv,
  exportRenderQueueManifestMarkdown,
  exportRenderQueueTemplateJson,
  filterRenderQueueJobs,
  parseAndApplyQueueTemplateImport,
  RENDER_QUEUE_TEMPLATE_SCHEMA,
  restoreQueueSnapshotPreservingRunning,
} from "../features/topbar/renderQueueExchangeEngine";

const INTERNAL_ID_PATTERN = /\brq_[a-zA-Z0-9_-]+\b/;

const HEX_COLOR_CLASS_PATTERN =
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via|placeholder:text)-\[#[0-9a-fA-F]{3,8}\]/;

const TAILWIND_PALETTE_CLASS_PATTERN =
  /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|zinc|neutral|gray|stone|black|white|amber|red|green|blue|emerald|cyan|purple|rose|sky|yellow)(?:-[0-9]{2,3})?(?:\/[0-9]{1,3})?\b/;

function parseRfc4180Csv(csv: string): string[][] {
  const clean = csv.startsWith("\uFEFF") ? csv.slice(1) : csv;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;

  while (i < clean.length) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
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
    } else if (ch === "\r" && clean[i + 1] === "\n") {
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

function makeSampleJobs(): RenderQueueJob[] {
  const j1 = createPresetRenderJob({
    presetId: "youtube_1080p",
    projectId: "proj_01",
    baseFileName: "ep01_main",
    durationMs: 60_000,
  });
  const j2 = createPresetRenderJob({
    presetId: "tiktok_shorts_9x16",
    projectId: "proj_01",
    baseFileName: "ep01_short",
    durationMs: 30_000,
  });
  const j3Base = createPresetRenderJob({
    presetId: "client_review_light",
    projectId: "proj_01",
    baseFileName: "ep01_review",
    durationMs: 60_000,
  });
  const j4Base = createPresetRenderJob({
    presetId: "thumbnail_png",
    projectId: "proj_01",
    baseFileName: "ep01_thumb",
    durationMs: 1_000,
  });
  const j5Base = createPresetRenderJob({
    presetId: "podcast_audio_only",
    projectId: "proj_01",
    baseFileName: "ep01_audio",
    durationMs: 60_000,
  });

  const j3: RenderQueueJob = { ...j3Base, status: "running", progressPct: 45 };
  const j4: RenderQueueJob = { ...j4Base, status: "completed", progressPct: 100 };
  const j5: RenderQueueJob = {
    ...j5Base,
    status: "failed",
    progressPct: 12,
    errorMessage: '出力先 "disk" | エラー\n容量不足, 確認してください',
  };

  return [j1, j2, j3, j4, j5];
}

describe("Issue #713: 書き出し待機一覧の検索・状態絞り込み・複数件一括整理・納品一覧表と構成交換・取り消し", () => {
  it("出力名・プリセット・形式の横断検索と状態別絞り込み・件数集計を検証する", () => {
    const jobs = makeSampleJobs();
    expect(computeStatusFilterCounts(jobs)).toEqual({
      all: 5,
      queued: 2,
      completed: 1,
      failed: 1,
    });

    expect(filterRenderQueueJobs(jobs, "queued").map((j) => j.id)).toEqual([
      jobs[0].id,
      jobs[1].id,
    ]);
    expect(filterRenderQueueJobs(jobs, "completed").map((j) => j.id)).toEqual([jobs[3].id]);
    expect(filterRenderQueueJobs(jobs, "failed").map((j) => j.id)).toEqual([jobs[4].id]);
    expect(filterRenderQueueJobs(jobs, "all", "shorts").map((j) => j.id)).toEqual([jobs[1].id]);
    expect(filterRenderQueueJobs(jobs, "all", "PNG").map((j) => j.id)).toEqual([jobs[3].id]);
    expect(filterRenderQueueJobs(jobs, "all", "一致しない語句")).toEqual([]);
  });

  it("複数選択一括操作（プリセット/形式変更・複製・削除）および Undo/Redo で実行中ジョブを厳格に保護する", () => {
    const jobs = makeSampleJobs();
    const targetIds = [jobs[0].id, jobs[1].id, jobs[2].id]; // j3 is running!

    // 一括プリセット変更: 待機2件のみ更新、実行中1件は保護
    const presetRes = batchUpdateJobsPreset(jobs, targetIds, "youtube_4k");
    expect(presetRes.affectedCount).toBe(2);
    expect(presetRes.protectedCount).toBe(1);
    expect(presetRes.jobs[0].presetId).toBe("youtube_4k");
    expect(presetRes.jobs[1].presetId).toBe("youtube_4k");
    expect(presetRes.jobs[2].presetId).toBe("client_review_light");
    expect(presetRes.jobs[2].status).toBe("running");

    // 一括形式変更: 待機2件のみ更新、実行中1件は保護
    const fmtRes = batchUpdateJobsFormat(presetRes.jobs, targetIds, "webm_vp9");
    expect(fmtRes.affectedCount).toBe(2);
    expect(fmtRes.protectedCount).toBe(1);
    expect(fmtRes.jobs[0].format).toBe("webm_vp9");
    expect(fmtRes.jobs[2].format).toBe("mp4_h264");

    // 一括複製
    const dupRes = batchDuplicateJobs(jobs, [jobs[0].id, jobs[1].id]);
    expect(dupRes.affectedCount).toBe(2);
    expect(dupRes.jobs).toHaveLength(jobs.length + 2);

    // 一括削除: 実行中ジョブは削除されず保護される
    const delRes = batchRemoveJobs(jobs, targetIds);
    expect(delRes.affectedCount).toBe(2);
    expect(delRes.protectedCount).toBe(1);
    expect(delRes.jobs.some((j) => j.id === jobs[2].id && j.status === "running")).toBe(true);
    expect(delRes.jobs.some((j) => j.id === jobs[0].id)).toBe(false);

    // Undo 復元時に現在実行中のジョブが上書き・消失しない
    const liveRunningState = delRes.jobs.map((j) =>
      j.id === jobs[2].id ? { ...j, status: "running" as const, progressPct: 88 } : j,
    );
    const snapshotWithoutRunning = jobs.filter((j) => j.id !== jobs[2].id);
    const restored = restoreQueueSnapshotPreservingRunning(
      liveRunningState,
      snapshotWithoutRunning,
    );
    expect(restored.some((j) => j.id === jobs[0].id)).toBe(true);
    expect(restored.find((j) => j.id === jobs[2].id)?.progressPct).toBe(88);
    expect(restored.find((j) => j.id === jobs[2].id)?.status).toBe("running");
  });

  it("Markdown/CSV納品一覧表の特殊文字エスケープ・0件安全出力・内部ID非露出を検証する", () => {
    const jobs = makeSampleJobs();
    const csv = exportRenderQueueManifestCsv(jobs, { includeBom: true });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).not.toMatch(INTERNAL_ID_PATTERN);
    const parsed = parseRfc4180Csv(csv);
    expect(parsed).toHaveLength(jobs.length + 1);
    expect(parsed[0]).toHaveLength(12);
    expect(parsed[5][11]).toBe('出力先 "disk" | エラー\n容量不足, 確認してください');

    const md = exportRenderQueueManifestMarkdown(jobs);
    expect(md).toContain("# 書き出し納品マニフェスト");
    expect(md).not.toMatch(INTERNAL_ID_PATTERN);
    const failedLine = md.split("\n").find((l) => l.startsWith("| 5 |"));
    expect(failedLine).toBeDefined();
    expect(failedLine).toContain('出力先 "disk" \\| エラー 容量不足, 確認してください');
    // Unescaped pipes for 9 columns must remain exactly 10
    const unescaped = (failedLine ?? "").replaceAll("\\|", "").match(/\|/g) ?? [];
    expect(unescaped).toHaveLength(10);

    // 0 件安全出力
    const emptyMd = exportRenderQueueManifestMarkdown([]);
    expect(emptyMd).not.toContain("NaN");
    expect(emptyMd).toContain("登録されている書き出し予定はありません。");
    const emptyCsv = exportRenderQueueManifestCsv([], { includeBom: false });
    expect(parseRfc4180Csv(emptyCsv)).toHaveLength(1);
  });

  it("構成JSONの書き出し・重複3モード取込（実行中保護・制御文字サニタイズ）・破損入力防御を検証する", () => {
    const jobs = makeSampleJobs();
    const exportedJson = exportRenderQueueTemplateJson(jobs, "2026-12-23T00:00:00.000Z");
    expect(exportedJson).not.toMatch(INTERNAL_ID_PATTERN);

    // 異常入力防御
    expect(
      parseAndApplyQueueTemplateImport("{broken", jobs, {
        duplicateMode: "skip",
        projectId: "p",
        durationMs: 1000,
      }).ok,
    ).toBe(false);
    expect(
      parseAndApplyQueueTemplateImport(
        JSON.stringify({ schema: RENDER_QUEUE_TEMPLATE_SCHEMA, jobs: [] }),
        jobs,
        { duplicateMode: "skip", projectId: "p", durationMs: 1000 },
      ).ok,
    ).toBe(false);
    expect(
      parseAndApplyQueueTemplateImport(JSON.stringify({ schema: "wrong" }), jobs, {
        duplicateMode: "skip",
        projectId: "p",
        durationMs: 1000,
      }).ok,
    ).toBe(false);

    // 空状態への取り込み
    const emptyImport = parseAndApplyQueueTemplateImport(exportedJson, [], {
      duplicateMode: "skip",
      projectId: "proj_new",
      durationMs: 10_000,
    });
    expect(emptyImport.ok).toBe(true);
    expect(emptyImport.summary.added).toBe(5);
    expect(emptyImport.jobs).toHaveLength(5);

    // 混在パック（重複待機 / 重複実行中 / 不正項目 / 制御文字・相対パス）
    const mixedJson = JSON.stringify({
      schema: RENDER_QUEUE_TEMPLATE_SCHEMA,
      jobs: [
        null,
        { presetId: "invalid", format: "mp4_h264", outputPath: "bad.mp4" },
        {
          presetId: "youtube_4k",
          format: "mp4_h264",
          label: "上書きラベル\n改行",
          outputPath: jobs[0].outputPath,
          width: 3840,
          height: 2160,
          fps: 60,
        },
        {
          presetId: "youtube_1080p",
          format: "mp4_h264",
          label: "実行中上書き試行",
          outputPath: jobs[2].outputPath,
        },
        {
          presetId: "youtube_1080p",
          format: "mp4_h264",
          label: "サニタイズ確認\t\n",
          outputPath: "../../safe_out\r\n.mp4",
        },
      ],
    });

    // overwrite モード: 待機中は上書き、実行中は保護、無効2件計上、パス/制御文字サニタイズ
    const overwriteRes = parseAndApplyQueueTemplateImport(mixedJson, jobs, {
      duplicateMode: "overwrite",
      projectId: "proj_01",
      durationMs: 60_000,
    });
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.summary).toEqual({
      added: 1,
      updated: 1,
      skipped: 1,
      invalid: 2,
      protectedCount: 1,
    });
    expect(overwriteRes.jobs[0].presetId).toBe("youtube_4k");
    expect(overwriteRes.jobs[0].label).toBe("上書きラベル 改行");
    expect(overwriteRes.jobs[2].status).toBe("running");
    expect(overwriteRes.jobs[2].label).toBe(jobs[2].label);
    const addedSanitized = overwriteRes.jobs[overwriteRes.jobs.length - 1];
    expect(addedSanitized.outputPath).not.toContain("..");
    expect(addedSanitized.outputPath).not.toMatch(/[\r\n]/);

    // rename モード: 重複名が連番リネームで追加される
    const renameRes = parseAndApplyQueueTemplateImport(exportedJson, jobs, {
      duplicateMode: "rename",
      projectId: "proj_01",
      durationMs: 60_000,
    });
    expect(renameRes.ok).toBe(true);
    expect(renameRes.summary.added).toBe(5);
    expect(renameRes.jobs).toHaveLength(10);
  });

  it("SSR描画で新設コントロールが表示され、追加UIに固定色クラスが含まれない", () => {
    const html = renderToStaticMarkup(
      createElement(RenderQueuePanel, {
        jobs: makeSampleJobs(),
        projectId: "proj_01",
        baseFileName: "ep01",
        durationMs: 60_000,
        isRunning: false,
        onChangeJobs: () => {},
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );

    expect(html).toContain('data-testid="render-queue-search-input"');
    expect(html).toContain('data-testid="render-queue-status-filter-all"');
    expect(html).toContain('data-testid="render-queue-status-filter-queued"');
    expect(html).toContain('data-testid="render-queue-status-filter-completed"');
    expect(html).toContain('data-testid="render-queue-status-filter-failed"');
    expect(html).toContain('data-testid="render-queue-undo-btn"');
    expect(html).toContain('data-testid="render-queue-redo-btn"');
    expect(html).toContain('data-testid="render-queue-exchange-toggle-btn"');
    expect(html).toContain('data-testid="render-queue-select-all-btn"');

    const panelPath = resolve(process.cwd(), "src/features/topbar/RenderQueuePanel.tsx");
    const source = readFileSync(panelPath, "utf8");
    expect(source.match(HEX_COLOR_CLASS_PATTERN)).toBeNull();
    expect(source.match(TAILWIND_PALETTE_CLASS_PATTERN)).toBeNull();
  });
});
