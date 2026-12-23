import { Copy, Download, FileSpreadsheet, FileText, Upload, X } from "lucide-react";
import { useState } from "react";
import type { WorldBibleEntry } from "./worldBibleEngine";
import {
  type BibleImportConflictPolicy,
  type BibleImportResult,
  exportWorldBibleToCsv,
  exportWorldBibleToJson,
  exportWorldBibleToMarkdown,
} from "./worldBibleExchangeEngine";

export type BibleExportFormat = "markdown" | "csv" | "json";
export type BibleExportTargetScope = "filtered" | "all";

export interface WorldBibleExchangeModalProps {
  open: boolean;
  allEntries: readonly WorldBibleEntry[];
  filteredEntries: readonly WorldBibleEntry[];
  documentTitle?: string;
  onClose: () => void;
  onImportJson: (rawJson: string, policy: BibleImportConflictPolicy) => BibleImportResult;
}

export function WorldBibleExchangeModal({
  open,
  allEntries,
  filteredEntries,
  documentTitle = "設定資料仕様書",
  onClose,
  onImportJson,
}: WorldBibleExchangeModalProps) {
  const [targetScope, setTargetScope] = useState<BibleExportTargetScope>("filtered");
  const [exportFormat, setExportFormat] = useState<BibleExportFormat>("markdown");
  const [exportText, setExportText] = useState("");
  const [importText, setImportText] = useState("");
  const [conflictPolicy, setConflictPolicy] = useState<BibleImportConflictPolicy>("skip");
  const [feedback, setFeedback] = useState<{
    readonly tone: "ok" | "warn";
    readonly text: string;
  } | null>(null);

  if (!open) return null;

  const activeEntries = targetScope === "all" ? allEntries : filteredEntries;

  const handleGenerateExport = (format: BibleExportFormat) => {
    setExportFormat(format);
    if (activeEntries.length === 0) {
      setExportText("");
      setFeedback({ tone: "warn", text: "書き出せる設定資料がありません" });
      return;
    }
    const output =
      format === "markdown"
        ? exportWorldBibleToMarkdown(activeEntries, documentTitle)
        : format === "csv"
          ? exportWorldBibleToCsv(activeEntries)
          : exportWorldBibleToJson(activeEntries, documentTitle);
    setExportText(output);
    const label =
      format === "markdown"
        ? "Markdown 仕様書"
        : format === "csv"
          ? "CSV 台帳（UTF-8 BOM 付き）"
          : "JSON 引き継ぎパック";
    setFeedback({
      tone: "ok",
      text: `${activeEntries.length} 件を ${label} 形式で生成しました`,
    });
  };

  const handleCopyExport = async () => {
    if (!exportText.trim()) {
      setFeedback({ tone: "warn", text: "先に書き出しを生成してください" });
      return;
    }
    try {
      await navigator.clipboard.writeText(exportText);
      setFeedback({ tone: "ok", text: "クリップボードへコピーしました" });
    } catch {
      setFeedback({ tone: "ok", text: "プレビュー欄のテキストを選択してコピーしてください" });
    }
  };

  const handleDownloadExport = () => {
    if (!exportText.trim()) {
      setFeedback({ tone: "warn", text: "先に書き出しを生成してください" });
      return;
    }
    const ext = exportFormat === "markdown" ? "md" : exportFormat === "csv" ? "csv" : "json";
    const mime =
      exportFormat === "markdown"
        ? "text/markdown;charset=utf-8"
        : exportFormat === "csv"
          ? "text/csv;charset=utf-8"
          : "application/json;charset=utf-8";
    const blob = new Blob([exportText], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `world-bible-export.${ext}`;
    anchor.click();
    URL.revokeObjectURL(url);
    setFeedback({ tone: "ok", text: `world-bible-export.${ext} を保存しました` });
  };

  const handleRunImport = () => {
    const result = onImportJson(importText, conflictPolicy);
    if (!result.ok) {
      setFeedback({
        tone: "warn",
        text: `${result.error ?? "取り込みに失敗しました"}${
          result.invalidCount > 0 ? `（無効 ${result.invalidCount} 件）` : ""
        }`,
      });
      return;
    }
    setFeedback({
      tone: result.addedCount > 0 || result.updatedCount > 0 ? "ok" : "warn",
      text: `追加 ${result.addedCount} 件 / 更新 ${result.updatedCount} 件 / スキップ ${result.skippedCount} 件 / 無効 ${result.invalidCount} 件`,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="設定資料の書き出し・取り込み"
      data-testid="world-bible-exchange-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="flex max-h-[90vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2.5">
          <div className="flex items-center gap-2 text-[12px] font-semibold">
            <Download className="h-4 w-4 text-[var(--accent-focus)]" />
            <span>設定資料の入出力（仕様書・台帳・引き継ぎパック）</span>
          </div>
          <button
            type="button"
            data-testid="world-bible-exchange-close-btn"
            aria-label="入出力ダイアログを閉じる"
            onClick={onClose}
            className="flex h-[24px] w-[24px] items-center justify-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-[11px]">
          {feedback && (
            <div
              data-testid="world-bible-exchange-feedback"
              className={`rounded-[4px] border px-3 py-2 text-[11px] font-medium ${
                feedback.tone === "ok"
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              }`}
            >
              {feedback.text}
            </div>
          )}

          {/* Export Section */}
          <section className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                外部配布・引き継ぎ書き出し
              </h3>
              <div className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 text-[10px]">
                <button
                  type="button"
                  data-testid="world-bible-export-scope-filtered"
                  aria-pressed={targetScope === "filtered"}
                  onClick={() => setTargetScope("filtered")}
                  className={`rounded-[2px] px-2 py-0.5 font-medium ${
                    targetScope === "filtered"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  表示中 ({filteredEntries.length})
                </button>
                <button
                  type="button"
                  data-testid="world-bible-export-scope-all"
                  aria-pressed={targetScope === "all"}
                  onClick={() => setTargetScope("all")}
                  className={`rounded-[2px] px-2 py-0.5 font-medium ${
                    targetScope === "all"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  全件 ({allEntries.length})
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="world-bible-export-md-btn"
                onClick={() => handleGenerateExport("markdown")}
                className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FileText className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span>Markdown 仕様書</span>
              </button>
              <button
                type="button"
                data-testid="world-bible-export-csv-btn"
                onClick={() => handleGenerateExport("csv")}
                className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span>CSV 台帳</span>
              </button>
              <button
                type="button"
                data-testid="world-bible-export-json-btn"
                onClick={() => handleGenerateExport("json")}
                className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                <span>JSON パック</span>
              </button>
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="world-bible-export-copy-btn"
                  onClick={() => void handleCopyExport()}
                  className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Copy className="h-3 w-3" />
                  <span>コピー</span>
                </button>
                <button
                  type="button"
                  data-testid="world-bible-export-save-btn"
                  onClick={handleDownloadExport}
                  className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3" />
                  <span>ファイル保存</span>
                </button>
              </div>
            </div>

            <textarea
              readOnly
              aria-label="書き出しプレビュー"
              data-testid="world-bible-export-preview"
              rows={7}
              value={exportText}
              placeholder="上のボタンから Markdown / CSV / JSON を生成するとここにプレビューが表示されます（内部識別子は含まれません）"
              className="w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10.5px] leading-snug text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />
          </section>

          {/* Import Section */}
          <section className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                JSON 引き継ぎパック一括取り込み
              </h3>
              <label className="flex items-center gap-1.5 text-[10.5px] text-[var(--text-secondary)]">
                <span className="whitespace-nowrap">同名の重複時</span>
                <select
                  aria-label="重複時の処理"
                  data-testid="world-bible-import-policy-select"
                  value={conflictPolicy}
                  onChange={(event) =>
                    setConflictPolicy(event.target.value as BibleImportConflictPolicy)
                  }
                  className="h-[24px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                >
                  <option value="skip">スキップ（既存を保持）</option>
                  <option value="overwrite">上書き更新（見本リンクは保護）</option>
                  <option value="rename">別名複製として追加</option>
                </select>
              </label>
            </div>

            <textarea
              aria-label="取り込む JSON テキスト"
              data-testid="world-bible-import-textarea"
              rows={6}
              value={importText}
              onChange={(event) => setImportText(event.target.value)}
              placeholder='{"version": 1, "entries": [...]}'
              className="w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10.5px] leading-snug text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] text-[var(--text-muted)]">
                取り込みは 1 回の操作として記録され、上部の「元に戻す」で丸ごと復帰できます
              </span>
              <button
                type="button"
                data-testid="world-bible-import-run-btn"
                onClick={handleRunImport}
                className="flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[10.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>JSON を取り込む</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
