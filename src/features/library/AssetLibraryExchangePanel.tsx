import { Check, ClipboardCopy, Download, FileJson, FileSpreadsheet, Upload, X } from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";
import {
  type CatalogDuplicateMode,
  exportAssetLibraryToCatalogJson,
  exportAssetLibraryToCsv,
} from "./assetLibraryExchangeEngine";

export interface AssetLibraryExchangePanelProps {
  visibleEntries: readonly AssetLibraryEntryDto_Serialize[];
  allEntries: readonly AssetLibraryEntryDto_Serialize[];
  favoriteIdSet: ReadonlySet<string>;
  bibleLinkedIdSet: ReadonlySet<string>;
  mutating: boolean;
  onClose: () => void;
  onImportCatalogJson: (rawJson: string, duplicateMode: CatalogDuplicateMode) => Promise<void>;
}

type ExportScope = "visible" | "all";
type ExchangeTab = "export" | "import";
type ExportFormat = "csv" | "json";

function triggerDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function AssetLibraryExchangePanel({
  visibleEntries,
  allEntries,
  favoriteIdSet,
  bibleLinkedIdSet,
  mutating,
  onClose,
  onImportCatalogJson,
}: AssetLibraryExchangePanelProps) {
  const [tab, setTab] = useState<ExchangeTab>("export");
  const [scope, setScope] = useState<ExportScope>("visible");
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [duplicateMode, setDuplicateMode] = useState<CatalogDuplicateMode>("skip");
  const [importText, setImportText] = useState("");
  const [copied, setCopied] = useState(false);
  const [localFeedback, setLocalFeedback] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const targetEntries = scope === "visible" ? visibleEntries : allEntries;

  const csvBody = useMemo(
    () =>
      exportAssetLibraryToCsv(targetEntries, {
        favoriteIdSet,
        bibleLinkedIdSet,
        includeBom: false,
      }),
    [targetEntries, favoriteIdSet, bibleLinkedIdSet],
  );

  const jsonBody = useMemo(
    () => exportAssetLibraryToCatalogJson(targetEntries, { favoriteIdSet }),
    [targetEntries, favoriteIdSet],
  );

  const previewText = format === "csv" ? csvBody : jsonBody;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(previewText);
      setCopied(true);
      setLocalFeedback(
        format === "csv"
          ? "CSV 台帳をクリップボードへコピーしました"
          : "JSON カタログをクリップボードへコピーしました",
      );
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setLocalFeedback("クリップボードへのコピーに失敗しました");
    }
  };

  const handleDownload = () => {
    if (format === "csv") {
      const content = exportAssetLibraryToCsv(targetEntries, {
        favoriteIdSet,
        bibleLinkedIdSet,
        includeBom: true,
      });
      triggerDownload("shared-asset-library.csv", content, "text/csv;charset=utf-8");
      setLocalFeedback(`${targetEntries.length} 件の CSV 台帳を保存しました`);
    } else {
      triggerDownload(
        "shared-asset-library-catalog.json",
        jsonBody,
        "application/json;charset=utf-8",
      );
      setLocalFeedback(`${targetEntries.length} 件の JSON カタログを保存しました`);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setImportText(text);
      setLocalFeedback(`「${file.name}」を読み込みました`);
    } catch {
      setLocalFeedback("ファイルの読み込みに失敗しました");
    }
  };

  const handleRunImport = async () => {
    await onImportCatalogJson(importText, duplicateMode);
  };

  return (
    <div
      data-testid="asset-library-exchange-panel"
      className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2.5 text-[11px] text-[var(--text-primary)]"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-[var(--text-primary)]">台帳書き出し / 取り込み</span>
          <div
            role="tablist"
            aria-label="台帳入出力切替"
            className="flex items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "export"}
              data-testid="asset-library-exchange-tab-export"
              onClick={() => setTab("export")}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold ${
                tab === "export"
                  ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Download className="h-3 w-3" />
              <span>書き出し</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "import"}
              data-testid="asset-library-exchange-tab-import"
              onClick={() => setTab("import")}
              className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] px-2 text-[10px] font-semibold ${
                tab === "import"
                  ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Upload className="h-3 w-3" />
              <span>JSON 取り込み</span>
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="台帳入出力パネルを閉じる"
          className="flex h-[22px] w-[22px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3 w-3" />
        </button>
      </div>

      {localFeedback && (
        <div
          role="status"
          className="mb-2 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          {localFeedback}
        </div>
      )}

      {tab === "export" ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={scope === "visible"}
                data-testid="asset-library-export-scope-visible"
                onClick={() => setScope("visible")}
                className={`h-[22px] rounded-[3px] border px-2 text-[10px] font-medium ${
                  scope === "visible"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                表示中のみ ({visibleEntries.length}件)
              </button>
              <button
                type="button"
                aria-pressed={scope === "all"}
                data-testid="asset-library-export-scope-all"
                onClick={() => setScope("all")}
                className={`h-[22px] rounded-[3px] border px-2 text-[10px] font-medium ${
                  scope === "all"
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                全件 ({allEntries.length}件)
              </button>

              <span className="h-3.5 w-[1px] bg-[var(--border-default)]" />

              <button
                type="button"
                aria-pressed={format === "csv"}
                data-testid="asset-library-export-format-csv"
                onClick={() => setFormat("csv")}
                className={`flex h-[22px] items-center gap-1 rounded-[3px] border px-2 text-[10px] font-medium ${
                  format === "csv"
                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                <FileSpreadsheet className="h-3 w-3" />
                <span>CSV 台帳</span>
              </button>
              <button
                type="button"
                aria-pressed={format === "json"}
                data-testid="asset-library-export-format-json"
                onClick={() => setFormat("json")}
                className={`flex h-[22px] items-center gap-1 rounded-[3px] border px-2 text-[10px] font-medium ${
                  format === "json"
                    ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                <FileJson className="h-3 w-3" />
                <span>JSON カタログ</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="asset-library-export-copy-btn"
                onClick={() => void handleCopy()}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-[var(--status-ok)]" />
                ) : (
                  <ClipboardCopy className="h-3 w-3 text-[var(--accent-focus)]" />
                )}
                <span>{copied ? "コピー済み" : "コピー"}</span>
              </button>
              <button
                type="button"
                data-testid="asset-library-export-download-btn"
                disabled={targetEntries.length === 0}
                onClick={handleDownload}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Download className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>{format === "csv" ? "CSV 保存" : "JSON 保存"}</span>
              </button>
            </div>
          </div>

          <pre
            data-testid="asset-library-export-preview"
            className="max-h-[110px] w-full overflow-auto rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)]"
          >
            {previewText}
          </pre>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] text-[var(--text-secondary)]">重複時の扱い:</span>
              <select
                aria-label="重複素材の扱い"
                data-testid="asset-library-import-duplicate-mode"
                value={duplicateMode}
                onChange={(e) => setDuplicateMode(e.target.value as CatalogDuplicateMode)}
                className="h-[24px] rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)]"
              >
                <option value="skip">スキップ（既存を保持）</option>
                <option value="overwrite">上書き（説明・評価・タグ更新）</option>
                <option value="duplicate">複製として追加（別名で新規登録）</option>
              </select>

              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                data-testid="asset-library-import-file-btn"
                onClick={() => fileInputRef.current?.click()}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FileJson className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>JSON ファイル選択</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="asset-library-import-submit-btn"
              disabled={mutating || importText.trim().length === 0}
              onClick={() => void handleRunImport()}
              className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Upload className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>カタログを取り込む</span>
            </button>
          </div>

          <textarea
            data-testid="asset-library-import-textarea"
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder="ここに書き出した JSON カタログを貼り付けるか、「JSON ファイル選択」から読み込んでください"
            className="h-[82px] w-full resize-none rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
        </div>
      )}
    </div>
  );
}
