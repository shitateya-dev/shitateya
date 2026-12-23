import { Copy, Download, FileSpreadsheet, FileText, Upload, X } from "lucide-react";
import { type ChangeEvent, useEffect, useId, useRef, useState } from "react";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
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

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const OBJECT_URL_REVOKE_DELAY_MS = 1000;
const COPY_RESET_DELAY_MS = 2000;
const FEEDBACK_ELEMENT_ID = "world-bible-exchange-feedback";
const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:opacity-100 disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

function measureUtf8Bytes(raw: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(raw).length;
  }
  let bytes = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function hasDisallowedControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function validateImportJsonText(raw: string): { ok: true } | { ok: false; error: string } {
  if (hasDisallowedControlChar(raw)) {
    return {
      ok: false,
      error: "取り込む JSON に使用できない制御文字が含まれています。",
    };
  }
  if (!raw.trim()) {
    return {
      ok: false,
      error: "取り込む JSON テキストが空です。",
    };
  }
  if (measureUtf8Bytes(raw) > MAX_IMPORT_BYTES) {
    return {
      ok: false,
      error: "取り込むデータが上限（5 MB）を超えています。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error: "JSON の構文が正しくありません。",
    };
  }
  const hasEntriesArray =
    Array.isArray(parsed) ||
    (Boolean(parsed) &&
      typeof parsed === "object" &&
      Array.isArray((parsed as Record<string, unknown>).entries));
  if (!hasEntriesArray) {
    return {
      ok: false,
      error: "JSON は配列または entries 配列を含むオブジェクトにしてください。",
    };
  }
  return { ok: true };
}

function readImportFileText(file: File): Promise<string> {
  if (file.size === 0) {
    return Promise.reject(new Error("選択されたファイルが空です。"));
  }
  if (file.size > MAX_IMPORT_BYTES) {
    return Promise.reject(new Error("ファイルサイズが上限（5 MB）を超えています。"));
  }
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    if (typeof FileReader === "undefined") {
      reject(new Error("この環境ではファイル読み込みに対応していません。"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("ファイル内容をテキストとして読み込めませんでした。"));
      }
    };
    reader.onerror = () => reject(new Error("ファイルの読み込みに失敗しました。"));
    reader.onabort = () => reject(new Error("ファイルの読み込みが中断されました。"));
    reader.readAsText(file, "utf-8");
  });
}

export function WorldBibleExchangeModal({
  open,
  allEntries,
  filteredEntries,
  documentTitle = "設定資料仕様書",
  onClose,
  onImportJson,
}: WorldBibleExchangeModalProps) {
  const titleId = useId();
  const [targetScope, setTargetScope] = useState<BibleExportTargetScope>("filtered");
  const [exportFormat, setExportFormat] = useState<BibleExportFormat>("markdown");
  const [exportText, setExportText] = useState("");
  const [importText, setImportText] = useState("");
  const [importInvalid, setImportInvalid] = useState(false);
  const [conflictPolicy, setConflictPolicy] = useState<BibleImportConflictPolicy>("skip");
  const [isCopying, setIsCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isReadingFile, setIsReadingFile] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);

  const isMountedRef = useRef(true);
  const asyncEpochRef = useRef(0);
  const copyInFlightRef = useRef(false);
  const downloadInFlightRef = useRef(false);
  const importReadingRef = useRef(false);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRevokeRef = useRef<Map<ReturnType<typeof setTimeout>, string>>(new Map());
  const backdropMouseDownRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const isBusyRef = useRef(false);
  isBusyRef.current =
    isCopying || isReadingFile || copyInFlightRef.current || importReadingRef.current;

  // Unmount-only cleanup: revoke all pending Blob URLs once and cancel timers.
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      asyncEpochRef.current += 1;
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
      for (const [timer, url] of pendingRevokeRef.current.entries()) {
        clearTimeout(timer);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures.
        }
      }
      pendingRevokeRef.current.clear();
    };
  }, []);

  // Register Escape handler strictly when open (sole owner; keeps handler registered while busy
  // to block lower Escape handlers from penetrating during copy/file read).
  useEffect(() => {
    if (!open) {
      asyncEpochRef.current += 1;
      copyInFlightRef.current = false;
      importReadingRef.current = false;
      backdropMouseDownRef.current = false;
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
      setIsCopying(false);
      setCopied(false);
      setIsReadingFile(false);
      setFeedback(null);
      setImportInvalid(false);
      setExportText("");
      return;
    }

    backdropMouseDownRef.current = false;
    return registerModalEscapeHandler(() => {
      if (isBusyRef.current) return;
      onCloseRef.current();
    });
  }, [open]);

  // Reset backdrop pointer tracking on window blur/pointercancel without clearing user drafts.
  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const resetPointer = () => {
      backdropMouseDownRef.current = false;
    };
    window.addEventListener("blur", resetPointer);
    window.addEventListener("pointercancel", resetPointer);
    return () => {
      window.removeEventListener("blur", resetPointer);
      window.removeEventListener("pointercancel", resetPointer);
    };
  }, [open]);

  if (!open) return null;

  const activeEntries = targetScope === "all" ? allEntries : filteredEntries;

  const handleChangeScope = (nextScope: BibleExportTargetScope) => {
    if (nextScope === targetScope) return;
    setTargetScope(nextScope);
    if (exportText) {
      setExportText("");
      setFeedback({
        tone: "ok",
        text: "書き出し対象範囲を変更しました。プレビューを再生成してください。",
      });
    }
  };

  const handleGenerateExport = (format: BibleExportFormat) => {
    setExportFormat(format);
    if (activeEntries.length === 0) {
      setExportText("");
      setFeedback({ tone: "error", text: "書き出せる設定資料がありません。" });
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
      text: `${activeEntries.length} 件を ${label} 形式で生成しました。`,
    });
  };

  const handleCopyExport = async () => {
    if (!exportText.trim()) {
      setFeedback({ tone: "error", text: "先に書き出しを生成してください。" });
      return;
    }
    if (copyInFlightRef.current) return;
    if (copyResetTimerRef.current !== null) {
      clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
    const epoch = asyncEpochRef.current;
    copyInFlightRef.current = true;
    isBusyRef.current = true;
    setIsCopying(true);
    setCopied(false);
    try {
      if (
        typeof navigator === "undefined" ||
        typeof navigator.clipboard?.writeText !== "function"
      ) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(exportText);
      if (!isMountedRef.current || asyncEpochRef.current !== epoch) return;
      setCopied(true);
      setFeedback({ tone: "ok", text: "クリップボードへコピーしました。" });
      copyResetTimerRef.current = setTimeout(() => {
        copyResetTimerRef.current = null;
        if (isMountedRef.current && asyncEpochRef.current === epoch) {
          setCopied(false);
        }
      }, COPY_RESET_DELAY_MS);
    } catch {
      if (!isMountedRef.current || asyncEpochRef.current !== epoch) return;
      setCopied(false);
      setFeedback({
        tone: "error",
        text: "コピーに失敗しました。プレビュー欄のテキストを選択してコピーしてください。",
      });
    } finally {
      if (isMountedRef.current && asyncEpochRef.current === epoch) {
        copyInFlightRef.current = false;
        isBusyRef.current = importReadingRef.current;
        setIsCopying(false);
      }
    }
  };

  const handleDownloadExport = () => {
    if (!exportText.trim()) {
      setFeedback({ tone: "error", text: "先に書き出しを生成してください。" });
      return;
    }
    if (downloadInFlightRef.current) return;
    downloadInFlightRef.current = true;
    let url: string | null = null;
    let anchor: HTMLAnchorElement | null = null;
    try {
      if (typeof Blob === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
        throw new Error("download unsupported");
      }
      const ext = exportFormat === "markdown" ? "md" : exportFormat === "csv" ? "csv" : "json";
      const mime =
        exportFormat === "markdown"
          ? "text/markdown;charset=utf-8"
          : exportFormat === "csv"
            ? "text/csv;charset=utf-8"
            : "application/json;charset=utf-8";
      const blob = new Blob([exportText], { type: mime });
      url = URL.createObjectURL(blob);
      const createdUrl = url;
      anchor = document.createElement("a");
      anchor.href = createdUrl;
      anchor.download = `world-bible-export.${ext}`;
      document.body.appendChild(anchor);
      anchor.click();
      const timer = setTimeout(() => {
        pendingRevokeRef.current.delete(timer);
        try {
          URL.revokeObjectURL(createdUrl);
        } catch {
          // Ignore revoke failures.
        }
      }, OBJECT_URL_REVOKE_DELAY_MS);
      pendingRevokeRef.current.set(timer, createdUrl);
      setFeedback({ tone: "ok", text: `world-bible-export.${ext} を保存しました。` });
    } catch {
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures.
        }
      }
      setFeedback({ tone: "error", text: "ファイルの保存に失敗しました。" });
    } finally {
      anchor?.remove();
      downloadInFlightRef.current = false;
    }
  };

  const handleImportFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file || importReadingRef.current) return;

    const epoch = asyncEpochRef.current;
    importReadingRef.current = true;
    isBusyRef.current = true;
    setIsReadingFile(true);
    try {
      const text = await readImportFileText(file);
      if (!isMountedRef.current || asyncEpochRef.current !== epoch) return;
      const validation = validateImportJsonText(text);
      if (!validation.ok) {
        setImportText("");
        setImportInvalid(true);
        setFeedback({ tone: "error", text: validation.error });
        return;
      }
      setImportText(text);
      setImportInvalid(false);
      setFeedback({
        tone: "ok",
        text: `ファイル「${file.name}」を読み込みました。「JSON を取り込む」を押してください。`,
      });
    } catch (err) {
      if (!isMountedRef.current || asyncEpochRef.current !== epoch) return;
      setImportText("");
      setImportInvalid(true);
      const message =
        err instanceof Error && err.message ? err.message : "ファイルの読み込みに失敗しました。";
      setFeedback({ tone: "error", text: message });
    } finally {
      if (isMountedRef.current && asyncEpochRef.current === epoch) {
        importReadingRef.current = false;
        isBusyRef.current = copyInFlightRef.current;
        setIsReadingFile(false);
      }
    }
  };

  const handleRunImport = () => {
    if (importReadingRef.current) return;
    const validation = validateImportJsonText(importText);
    if (!validation.ok) {
      setImportInvalid(true);
      setFeedback({ tone: "error", text: validation.error });
      return;
    }

    let result: BibleImportResult;
    try {
      result = onImportJson(importText, conflictPolicy);
    } catch {
      setImportInvalid(true);
      setFeedback({ tone: "error", text: "取り込み処理中にエラーが発生しました。" });
      return;
    }

    if (!result.ok) {
      setImportInvalid(true);
      setFeedback({
        tone: "error",
        text: `${result.error ?? "取り込みに失敗しました"}${
          result.invalidCount > 0 ? `（無効 ${result.invalidCount} 件）` : ""
        }`,
      });
      return;
    }

    setImportInvalid(false);
    const hasChanges = result.addedCount > 0 || result.updatedCount > 0;
    setFeedback({
      tone: hasChanges ? "ok" : "error",
      text: `追加 ${result.addedCount} 件 / 更新 ${result.updatedCount} 件 / スキップ ${result.skippedCount} 件 / 無効 ${result.invalidCount} 件`,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="world-bible-exchange-modal"
      onMouseDown={(event) => {
        backdropMouseDownRef.current =
          event.button === 0 && event.target === event.currentTarget && !isBusyRef.current;
      }}
      onMouseUp={(event) => {
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (
          startedOnBackdrop &&
          event.button === 0 &&
          event.target === event.currentTarget &&
          !isBusyRef.current
        ) {
          onCloseRef.current();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-2 backdrop-blur-[2px] sm:p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl sm:max-h-[90vh]">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-2 text-[12px] font-semibold">
            <Download className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            <h2 id={titleId} className="truncate text-[12px] font-semibold">
              設定資料の入出力（仕様書・台帳・引き継ぎパック）
            </h2>
          </div>
          <button
            type="button"
            data-testid="world-bible-exchange-close-btn"
            aria-label="入出力ダイアログを閉じる"
            onClick={() => {
              if (!isBusyRef.current) onCloseRef.current();
            }}
            className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 text-[11px] sm:p-4">
          {feedback && (
            <div
              id={FEEDBACK_ELEMENT_ID}
              role={feedback.tone === "error" ? "alert" : "status"}
              aria-live={feedback.tone === "error" ? "assertive" : "polite"}
              data-testid="world-bible-exchange-feedback"
              className={`flex items-start justify-between gap-2 rounded-[4px] border px-3 py-2 text-[11px] font-medium leading-snug ${
                feedback.tone === "ok"
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              }`}
            >
              <span className="min-w-0 break-words">{feedback.text}</span>
              <button
                type="button"
                aria-label="通知を閉じる"
                onClick={() => setFeedback(null)}
                className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                閉じる
              </button>
            </div>
          )}

          {/* Export Section */}
          <section className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
                外部配布・引き継ぎ書き出し
              </h3>
              <div className="flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 text-[10px]">
                <button
                  type="button"
                  data-testid="world-bible-export-scope-filtered"
                  aria-pressed={targetScope === "filtered"}
                  onClick={() => handleChangeScope("filtered")}
                  className={`whitespace-nowrap rounded-[2px] px-2 py-0.5 font-medium transition-colors ${
                    targetScope === "filtered"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  表示中 ({filteredEntries.length})
                </button>
                <button
                  type="button"
                  data-testid="world-bible-export-scope-all"
                  aria-pressed={targetScope === "all"}
                  onClick={() => handleChangeScope("all")}
                  className={`whitespace-nowrap rounded-[2px] px-2 py-0.5 font-medium transition-colors ${
                    targetScope === "all"
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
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
                className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                <span>Markdown 仕様書</span>
              </button>
              <button
                type="button"
                data-testid="world-bible-export-csv-btn"
                onClick={() => handleGenerateExport("csv")}
                className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                <span>CSV 台帳</span>
              </button>
              <button
                type="button"
                data-testid="world-bible-export-json-btn"
                onClick={() => handleGenerateExport("json")}
                className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
                <span>JSON パック</span>
              </button>
              <div className="flex flex-wrap items-center gap-1.5 sm:ml-auto">
                <button
                  type="button"
                  disabled={isCopying}
                  data-testid="world-bible-export-copy-btn"
                  onClick={() => void handleCopyExport()}
                  className={`flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                >
                  <Copy className="h-3 w-3 shrink-0" />
                  <span>{isCopying ? "コピー中..." : copied ? "コピー済み" : "コピー"}</span>
                </button>
                <button
                  type="button"
                  data-testid="world-bible-export-save-btn"
                  onClick={handleDownloadExport}
                  className="flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3 shrink-0" />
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
              className="w-full rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[11px] leading-snug text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />
          </section>

          {/* Import Section */}
          <section className="space-y-2 rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
                JSON 引き継ぎパック一括取り込み
              </h3>
              <label className="flex max-w-full min-w-0 items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                <span className="shrink-0 whitespace-nowrap">同名の重複時</span>
                <select
                  aria-label="重複時の処理"
                  data-testid="world-bible-import-policy-select"
                  value={conflictPolicy}
                  onChange={(event) =>
                    setConflictPolicy(event.target.value as BibleImportConflictPolicy)
                  }
                  className="h-[24px] min-w-0 max-w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                >
                  <option value="skip">スキップ（既存を保持）</option>
                  <option value="overwrite">上書き更新（見本リンクは保護）</option>
                  <option value="rename">別名複製として追加</option>
                </select>
              </label>
            </div>

            <textarea
              aria-label="取り込む JSON テキスト"
              aria-invalid={importInvalid ? "true" : undefined}
              aria-describedby={importInvalid && feedback ? FEEDBACK_ELEMENT_ID : undefined}
              readOnly={isReadingFile}
              data-testid="world-bible-import-textarea"
              rows={6}
              value={importText}
              onChange={(event) => {
                setImportText(event.target.value);
                if (importInvalid) setImportInvalid(false);
              }}
              placeholder='{"version": 1, "entries": [...]}'
              className={`w-full rounded-[4px] border bg-[var(--bg-canvas)] p-2 font-mono text-[11px] leading-snug text-[var(--text-primary)] outline-none ${
                importInvalid
                  ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              data-testid="world-bible-import-file-input"
              onChange={(event) => void handleImportFileChange(event)}
              className="hidden"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 text-[10px] leading-snug text-[var(--text-muted)]">
                取り込みは 1 回の操作として記録され、上部の「元に戻す」で丸ごと復帰できます（上限 5
                MB）
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={isReadingFile}
                  data-testid="world-bible-import-file-btn"
                  onClick={() => fileInputRef.current?.click()}
                  className={`flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  <span>{isReadingFile ? "読込中..." : "ファイルから読込"}</span>
                </button>
                <button
                  type="button"
                  disabled={isReadingFile}
                  data-testid="world-bible-import-run-btn"
                  onClick={handleRunImport}
                  className={`flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  <span>JSON を取り込む</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
