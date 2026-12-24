/**
 * Collapsible Broadcast & Streaming Subtitle Timing QC Studio Panel (Issue #1371).
 *
 * UI / A11y / Security invariants:
 * - Collapsed by default (ZERO localStorage setItem/removeItem while collapsed).
 * - Quarantine / top-level corruption banner & recovery confirm modal ALWAYS visible
 *   even when `disabled={true}` (confirm/mutation buttons disabled; Cancel/Escape remain usable).
 * - Single exclusive `role="alert"` + `role="status"`.
 * - Confirm modal double-fire prevention (`WeakSet<object>` lock kept until close).
 * - LIFO Escape stack via `registerModalEscapeHandler` (ZERO `window.addEventListener("keydown")`).
 * - FileReader generation token + pre-abort selectedFile stash + `WeakSet<FileReader>` self-abort
 *   + abort on protected transition + latest protection / `isOpenRef` / `string` re-check in `onload`.
 * - `blob:` 3-point validation (createObjectURL result, same-origin `blob:` prefix, unmount revoke),
 *   immediate revoke on error, grace timer on success, never revokes invalid URLs.
 * - Both-side button guards (`disabled` + handler re-check) + IME / repeat / modifier key non-block
 *   (`blockedKeyTargetRef` + `consumeBlockedKeyClick` + `defaultPrevented === false` +
 *   `keyup` / `blur` / `pointerdown` release).
 * - Strictly uses `src/styles/theme.css` CSS variables (no hardcoded hex/rgba, no `<10px`, no banned opacity).
 */

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Redo2,
  ShieldAlert,
  Sparkles,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  autoRepairSubtitleCues,
  evaluateSubtitleTimingQc,
  exportSubtitleQcCsv,
  exportSubtitleQcMarkdown,
  exportSubtitleQcPackJson,
  MAX_SNAP_FRAMES,
  renderTimelineShotCutSvg,
  SUBTITLE_QC_MAX_PACK_BYTES,
  SUBTITLE_QC_PROFILE_LIST,
  SUBTITLE_QC_SAMPLES,
  SUPPORTED_FPS_LIST,
  type SubtitleQcLanguageMode,
  type SubtitleQcProfileId,
  type SubtitleQcSampleId,
  type SupportedFps,
  sanitizeExportFilename,
  VIOLATION_LABEL_JA,
} from "./subtitleTimingQcEngine";
import { subtitleTimingQcActions, useSubtitleTimingQcStore } from "./subtitleTimingQcStore";

export interface SubtitleTimingQcStudioPanelProps {
  readonly projectId: string | null | undefined;
  readonly storage?: Storage | null;
  readonly disabled?: boolean;
  readonly defaultExpanded?: boolean;
}

type RecoveryModalKind = null | "quarantine" | "corruption";

const DISABLED_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const BLOB_REVOKE_GRACE_MS = 1000;

function isSafeSameOriginBlobUrl(url: unknown): url is string {
  if (typeof url !== "string" || !url.startsWith("blob:")) return false;
  if (typeof window === "undefined" || !window.location?.origin) {
    return url.startsWith("blob:");
  }
  const origin = window.location.origin;
  if (origin === "null") return url.startsWith("blob:null/");
  return url.startsWith(`blob:${origin}/`);
}

function readThemeMode(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement?.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function isInteractiveActivationKey(key: string): boolean {
  return key === "Enter" || key === " ";
}

function hasBlockingModifier(ev: KeyboardEvent<HTMLElement>): boolean {
  return ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey;
}

export function SubtitleTimingQcStudioPanel({
  projectId,
  storage,
  disabled = false,
  defaultExpanded = false,
}: SubtitleTimingQcStudioPanelProps) {
  const snapshot = useSubtitleTimingQcStore(projectId, storage);
  const [expanded, setExpanded] = useState<boolean>(defaultExpanded);
  const [selectedSampleId, setSelectedSampleId] = useState<SubtitleQcSampleId>("ja_drama_clean");
  const [showCompare, setShowCompare] = useState<boolean>(true);
  const [importOpen, setImportOpen] = useState<boolean>(false);
  const [importText, setImportText] = useState<string>("");
  const [recoveryModal, setRecoveryModal] = useState<RecoveryModalKind>(null);
  const [localAlert, setLocalAlert] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const isParentDisabled = Boolean(disabled);
  const isProtected = snapshot.quarantined || snapshot.storageCorrupted;
  const isEditLocked = isParentDisabled || isProtected;

  const mountedRef = useRef(true);
  const isOpenRef = useRef<boolean>(expanded);
  isOpenRef.current = expanded;
  const isProtectedRef = useRef<boolean>(isProtected);
  isProtectedRef.current = isProtected;
  const isParentDisabledRef = useRef<boolean>(isParentDisabled);
  isParentDisabledRef.current = isParentDisabled;
  const activeProjectIdRef = useRef<string | null | undefined>(projectId);
  activeProjectIdRef.current = projectId;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeReaderRef = useRef<FileReader | null>(null);
  const abortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const readTokenRef = useRef(0);
  const selectedFileRef = useRef<File | null>(null);

  const confirmModalLockRef = useRef<WeakSet<object>>(new WeakSet());
  const currentModalTokenRef = useRef<object | null>(null);
  const blockedKeyTargetRef = useRef<HTMLButtonElement | null>(null);
  const downloadTimersRef = useRef<Map<number, string>>(new Map());

  const abortActiveReader = useCallback((clearInput = true) => {
    readTokenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      abortedReadersRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // Ignore abort errors
      }
    }
    if (clearInput && fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  // Abort active reader on protected state or parent disabled transition
  useEffect(() => {
    if (isProtected || isParentDisabled) {
      abortActiveReader(true);
    }
  }, [abortActiveReader, isParentDisabled, isProtected]);

  // Abort active reader and clear transient messages when project changes
  const prevProjectRef = useRef<string | null | undefined>(projectId);
  useEffect(() => {
    if (prevProjectRef.current === projectId) return;
    prevProjectRef.current = projectId;
    abortActiveReader(true);
    selectedFileRef.current = null;
    setLocalAlert(null);
    setStatusMessage(null);
    setImportOpen(false);
    setRecoveryModal(null);
  }, [abortActiveReader, projectId]);

  // Unmount cleanup (StrictMode safe)
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader(false);
      if (typeof window !== "undefined") {
        for (const [timerId, url] of downloadTimersRef.current) {
          window.clearTimeout(timerId);
          if (isSafeSameOriginBlobUrl(url)) {
            try {
              URL.revokeObjectURL(url);
            } catch {
              // Ignore
            }
          }
        }
      }
      downloadTimersRef.current.clear();
    };
  }, [abortActiveReader]);

  // LIFO Escape handler via registerModalEscapeHandler (ZERO window.addEventListener("keydown"))
  useEffect(() => {
    if (recoveryModal === null && !importOpen) return;
    return registerModalEscapeHandler(() => {
      if (recoveryModal !== null) {
        currentModalTokenRef.current = null;
        setRecoveryModal(null);
      } else if (importOpen) {
        abortActiveReader(true);
        setImportOpen(false);
      }
    });
  }, [abortActiveReader, importOpen, recoveryModal]);

  // Guarded key handlers (IME / repeat / modifier non-block + click consume)
  const handleButtonKeyDown = useCallback((ev: KeyboardEvent<HTMLButtonElement>) => {
    if (!isInteractiveActivationKey(ev.key)) return;
    if (ev.defaultPrevented) return;
    if (ev.repeat || isImeComposingStudioKey(ev) || hasBlockingModifier(ev)) {
      blockedKeyTargetRef.current = ev.currentTarget;
      return;
    }
    if (blockedKeyTargetRef.current === ev.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const releaseBlockedKey = useCallback(
    (
      ev:
        | KeyboardEvent<HTMLButtonElement>
        | FocusEvent<HTMLButtonElement>
        | PointerEvent<HTMLButtonElement>,
    ) => {
      if (blockedKeyTargetRef.current === ev.currentTarget) {
        blockedKeyTargetRef.current = null;
      }
    },
    [],
  );

  const consumeBlockedKeyClick = useCallback((ev: MouseEvent<HTMLButtonElement>): boolean => {
    if (blockedKeyTargetRef.current === ev.currentTarget) {
      blockedKeyTargetRef.current = null;
      return true;
    }
    return false;
  }, []);

  const reportError = useCallback((msg: string) => {
    setStatusMessage(null);
    setLocalAlert(msg);
  }, []);

  const reportOk = useCallback((msg: string) => {
    setLocalAlert(null);
    subtitleTimingQcActions.clearError();
    setStatusMessage(msg);
  }, []);

  const displayedAlert = localAlert ?? snapshot.lastError;

  const evaluation = useMemo(() => {
    try {
      return evaluateSubtitleTimingQc(snapshot.config);
    } catch {
      return null;
    }
  }, [snapshot.config]);

  const repairPreview = useMemo(() => {
    if (!showCompare || !evaluation) return null;
    try {
      return autoRepairSubtitleCues(snapshot.config);
    } catch {
      return null;
    }
  }, [evaluation, showCompare, snapshot.config]);

  const svgTheme = readThemeMode();

  const timelineSvg = useMemo(() => {
    if (!evaluation) return "";
    return renderTimelineShotCutSvg(
      evaluation,
      showCompare && repairPreview && repairPreview.changedCount > 0
        ? repairPreview.reportAfter
        : null,
      svgTheme,
    );
  }, [evaluation, repairPreview, showCompare, svgTheme]);

  // 3-point validated blob download (never revokes invalid URL, immediate on error, grace timer on success)
  const triggerDownload = useCallback(
    (content: string, mimeType: string, filename: string): boolean => {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        reportError("この環境ではファイルダウンロードが利用できません");
        return false;
      }
      const safeName = sanitizeExportFilename(filename);
      let createdUrl: unknown = null;
      let anchor: HTMLAnchorElement | null = null;
      let scheduled = false;
      try {
        const blob = new Blob([content], { type: mimeType });
        createdUrl = URL.createObjectURL(blob);
        if (!isSafeSameOriginBlobUrl(createdUrl)) {
          reportError("安全でないダウンロード URL が生成されたため中止しました");
          return false;
        }
        anchor = document.createElement("a");
        anchor.href = createdUrl;
        anchor.download = safeName;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        if (typeof window !== "undefined") {
          const validUrl = createdUrl;
          const timerId = window.setTimeout(() => {
            downloadTimersRef.current.delete(timerId);
            if (isSafeSameOriginBlobUrl(validUrl)) {
              try {
                URL.revokeObjectURL(validUrl);
              } catch {
                // Ignore
              }
            }
          }, BLOB_REVOKE_GRACE_MS);
          downloadTimersRef.current.set(timerId, validUrl);
          scheduled = true;
        }
        return true;
      } catch {
        reportError("ファイルの書き出しに失敗しました");
        return false;
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore
          }
        }
        if (!scheduled && isSafeSameOriginBlobUrl(createdUrl)) {
          try {
            URL.revokeObjectURL(createdUrl);
          } catch {
            // Ignore
          }
        }
      }
    },
    [reportError],
  );

  const openRecoveryModal = useCallback(
    (kind: Exclude<RecoveryModalKind, null>, ev: MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isParentDisabledRef.current) return;
      currentModalTokenRef.current = {};
      setRecoveryModal(kind);
    },
    [consumeBlockedKeyClick],
  );

  const handleConfirmRecovery = useCallback(
    (ev: MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isParentDisabledRef.current || recoveryModal === null) return;
      const token = currentModalTokenRef.current;
      if (!token || confirmModalLockRef.current.has(token)) {
        return; // Prevent same-batch double execution
      }
      confirmModalLockRef.current.add(token);

      const res =
        recoveryModal === "corruption"
          ? subtitleTimingQcActions.clearTopLevelCorruption(storage)
          : subtitleTimingQcActions.clearProjectQuarantine(projectId, storage);

      currentModalTokenRef.current = null;
      setRecoveryModal(null);
      if (!res.ok) {
        reportError(res.error ?? "保護状態の解除に失敗しました");
      } else {
        reportOk(
          recoveryModal === "corruption"
            ? "保存領域の破損状態を解除し初期化しました"
            : "この作品の隔離状態を解除しました",
        );
      }
    },
    [consumeBlockedKeyClick, projectId, recoveryModal, reportError, reportOk, storage],
  );

  const handleLoadSample = useCallback(
    (ev: MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked) return;
      const res = subtitleTimingQcActions.loadSample(projectId, selectedSampleId, storage);
      if (!res.ok) reportError(res.error ?? "見本データの読み込みに失敗しました");
      else reportOk("字幕見本を読み込みました");
    },
    [
      consumeBlockedKeyClick,
      isEditLocked,
      projectId,
      reportError,
      reportOk,
      selectedSampleId,
      storage,
    ],
  );

  const handleApplyRepair = useCallback(
    (ev: MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked) return;
      const res = subtitleTimingQcActions.applyAutoRepair(projectId, storage);
      if (!res.ok) {
        reportError(res.error ?? "自動整列の適用に失敗しました");
        return;
      }
      if ((res.changedCount ?? 0) === 0) {
        reportOk("自動整列の変更対象はありませんでした（完全不変）");
      } else {
        reportOk(
          `自動整列を適用しました（調整 ${res.changedCount} 件 / 残存要確認 ${res.unresolvableCount ?? 0} 件）`,
        );
      }
    },
    [consumeBlockedKeyClick, isEditLocked, projectId, reportError, reportOk, storage],
  );

  const handleUndo = useCallback(
    (ev: MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked) return;
      const res = subtitleTimingQcActions.undo(projectId, storage);
      if (!res.ok) reportError(res.error ?? "取り消せませんでした");
      else reportOk("直前の変更を取り消しました");
    },
    [consumeBlockedKeyClick, isEditLocked, projectId, reportError, reportOk, storage],
  );

  const handleRedo = useCallback(
    (ev: MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked) return;
      const res = subtitleTimingQcActions.redo(projectId, storage);
      if (!res.ok) reportError(res.error ?? "やり直せませんでした");
      else reportOk("変更をやり直しました");
    },
    [consumeBlockedKeyClick, isEditLocked, projectId, reportError, reportOk, storage],
  );

  const handleImportText = useCallback(
    (ev: MouseEvent<HTMLButtonElement>) => {
      if (consumeBlockedKeyClick(ev)) return;
      if (isEditLocked) return;
      const res = subtitleTimingQcActions.importPackJson(projectId, importText, storage);
      if (!res.ok) {
        reportError(res.error ?? "JSON パックの取り込みに失敗しました");
        return;
      }
      setImportText("");
      setImportOpen(false);
      reportOk("字幕 QC パック JSON を取り込みました");
    },
    [consumeBlockedKeyClick, importText, isEditLocked, projectId, reportError, reportOk, storage],
  );

  const handleImportFileChange = useCallback(
    (ev: ChangeEvent<HTMLInputElement>) => {
      const selectedFile = ev.target.files?.[0] ?? null;
      if (!selectedFile) return;
      if (isEditLocked) {
        ev.target.value = "";
        return;
      }
      if (selectedFile.size > SUBTITLE_QC_MAX_PACK_BYTES) {
        ev.target.value = "";
        reportError(
          `JSON ファイルサイズが上限（${SUBTITLE_QC_MAX_PACK_BYTES.toLocaleString()} bytes）を超えています`,
        );
        return;
      }
      // Stash selectedFile BEFORE abortActiveReader() clears input.value
      selectedFileRef.current = selectedFile;
      abortActiveReader(true);
      const token = readTokenRef.current;
      const startedProjectId = projectId;
      const fileToRead = selectedFileRef.current;
      if (!fileToRead) return;

      const reader = new FileReader();
      activeReaderRef.current = reader;
      reader.onload = () => {
        if (
          abortedReadersRef.current.has(reader) ||
          !mountedRef.current ||
          !isOpenRef.current ||
          isProtectedRef.current ||
          isParentDisabledRef.current ||
          readTokenRef.current !== token ||
          activeProjectIdRef.current !== startedProjectId
        ) {
          return;
        }
        activeReaderRef.current = null;
        if (typeof reader.result !== "string") {
          reportError("ファイルのテキスト読み取り結果が不正です");
          return;
        }
        const res = subtitleTimingQcActions.importPackJson(
          startedProjectId,
          reader.result,
          storage,
        );
        if (!res.ok) {
          reportError(res.error ?? "JSON パックの取り込みに失敗しました");
          return;
        }
        setImportOpen(false);
        reportOk("JSON ファイルから字幕 QC パックを読み込みました");
      };
      reader.onerror = () => {
        if (
          abortedReadersRef.current.has(reader) ||
          !mountedRef.current ||
          readTokenRef.current !== token
        ) {
          return;
        }
        activeReaderRef.current = null;
        reportError("JSON ファイルの読み込みに失敗しました");
      };
      reader.onabort = () => {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
      };
      reader.readAsText(fileToRead, "utf-8");
    },
    [abortActiveReader, isEditLocked, projectId, reportError, reportOk, storage],
  );

  const badgeClass =
    evaluation?.verdict === "fail"
      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
      : evaluation?.verdict === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";

  return (
    <section
      data-testid="subqc-panel"
      aria-label="字幕タイミング検査・自動整列スタジオ"
      className="flex min-w-0 flex-col gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[11px] text-[var(--text-primary)]"
    >
      {/* Hidden JSON import input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        aria-label="字幕 QC パック JSON ファイル選択"
        data-testid="subqc-file-input"
        onChange={handleImportFileChange}
        className="hidden"
      />

      {/* Accordion header toggle */}
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          data-testid="subqc-toggle"
          aria-expanded={expanded}
          onClick={(ev) => {
            if (consumeBlockedKeyClick(ev)) return;
            setExpanded((prev) => !prev);
          }}
          onKeyDown={handleButtonKeyDown}
          onKeyUp={releaseBlockedKey}
          onBlur={releaseBlockedKey}
          onPointerDown={releaseBlockedKey}
          className="flex min-w-0 flex-1 items-center gap-1 rounded-[2px] py-0.5 text-left font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <span className="truncate">タイミング QC・自動整列</span>
        </button>
        {evaluation && (
          <span
            data-testid="subqc-verdict-badge"
            className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${badgeClass}`}
          >
            {evaluation.verdict}
          </span>
        )}
      </div>

      {/* ALWAYS-VISIBLE Quarantine / Corruption Banner (even when collapsed or parent disabled) */}
      {(snapshot.storageCorrupted || snapshot.quarantined) && (
        <div
          data-testid={
            snapshot.storageCorrupted ? "subqc-corruption-banner" : "subqc-quarantine-banner"
          }
          className="flex flex-col gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-2 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex items-start gap-1">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">
              {snapshot.storageCorrupted
                ? "保存領域が破損しているため読取専用で保護しています。解除するまで保存を停止します。"
                : `この作品の設定は隔離保護中です（${snapshot.quarantineReason ?? "形式不正"}）。`}
            </span>
          </div>
          <button
            type="button"
            data-testid="subqc-open-recovery-btn"
            disabled={isParentDisabled}
            onClick={(ev) =>
              openRecoveryModal(snapshot.storageCorrupted ? "corruption" : "quarantine", ev)
            }
            onKeyDown={handleButtonKeyDown}
            onKeyUp={releaseBlockedKey}
            onBlur={releaseBlockedKey}
            onPointerDown={releaseBlockedKey}
            className={`h-[24px] rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_CLASS}`}
          >
            {snapshot.storageCorrupted ? "破損状態を解除..." : "隔離状態を解除..."}
          </button>
        </div>
      )}

      {/* Exclusive single role="alert" */}
      {displayedAlert && (
        <div
          role="alert"
          data-testid="subqc-alert"
          className="flex items-start justify-between gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex min-w-0 items-start gap-1">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="break-words">{displayedAlert}</span>
          </div>
          <button
            type="button"
            aria-label="エラー通知を閉じる"
            onClick={() => {
              setLocalAlert(null);
              subtitleTimingQcActions.clearError();
            }}
            className="shrink-0 rounded-[2px] p-0.5 hover:bg-[var(--btn-danger-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Status notice (only when no alert is active) */}
      {statusMessage && !displayedAlert && (
        <div
          role="status"
          data-testid="subqc-status"
          className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          <div className="flex min-w-0 items-center gap-1">
            <CheckCircle2 className="h-3 w-3 shrink-0" />
            <span className="truncate">{statusMessage}</span>
          </div>
          <button
            type="button"
            aria-label="完了通知を閉じる"
            onClick={() => setStatusMessage(null)}
            className="shrink-0 rounded-[2px] p-0.5 hover:bg-[var(--tone-emerald-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* ALWAYS-VISIBLE Recovery Confirm Modal (cancel/Escape works even if parent disabled) */}
      {recoveryModal !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="保護状態の解除確認"
          data-testid="subqc-recovery-modal"
          className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--bg-popover)] p-2 text-[10px] text-[var(--text-primary)]"
        >
          <p className="font-semibold text-[var(--btn-danger-fg)]">
            {recoveryModal === "corruption"
              ? "破損した保存領域を初期化しますか？"
              : "この作品の隔離データを破棄して既定値で再開しますか？"}
          </p>
          <p className="text-[var(--text-secondary)]">
            解除後は元データへ戻せません。他作品の健全データは影響を受けません。
          </p>
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              data-testid="subqc-recovery-cancel"
              onClick={() => {
                currentModalTokenRef.current = null;
                setRecoveryModal(null);
              }}
              className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="subqc-recovery-confirm"
              disabled={isParentDisabled}
              onClick={handleConfirmRecovery}
              onKeyDown={handleButtonKeyDown}
              onKeyUp={releaseBlockedKey}
              onBlur={releaseBlockedKey}
              onPointerDown={releaseBlockedKey}
              className={`h-[24px] rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_CLASS}`}
            >
              解除を実行
            </button>
          </div>
        </div>
      )}

      {/* Expanded studio body */}
      {expanded && (
        <div className="flex min-w-0 flex-col gap-2 border-t border-[var(--border-subtle)] pt-2">
          {/* Undo / Redo */}
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] text-[var(--text-muted)]">
              履歴 {snapshot.undoCount}/{snapshot.redoCount}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="subqc-undo-btn"
                disabled={isEditLocked || snapshot.undoCount === 0}
                onClick={handleUndo}
                onKeyDown={handleButtonKeyDown}
                onKeyUp={releaseBlockedKey}
                onBlur={releaseBlockedKey}
                onPointerDown={releaseBlockedKey}
                className={`inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                <Undo2 className="h-3 w-3" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="subqc-redo-btn"
                disabled={isEditLocked || snapshot.redoCount === 0}
                onClick={handleRedo}
                onKeyDown={handleButtonKeyDown}
                onKeyUp={releaseBlockedKey}
                onBlur={releaseBlockedKey}
                onPointerDown={releaseBlockedKey}
                className={`inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                <Redo2 className="h-3 w-3" />
                <span>進む</span>
              </button>
            </div>
          </div>

          {/* Sample selector */}
          <div className="flex flex-col gap-1">
            <label
              htmlFor="subqc-sample-select"
              className="text-[10px] text-[var(--text-secondary)]"
            >
              実務字幕見本
            </label>
            <div className="flex items-center gap-1">
              <select
                id="subqc-sample-select"
                data-testid="subqc-sample-select"
                disabled={isEditLocked}
                value={selectedSampleId}
                onChange={(ev) => setSelectedSampleId(ev.target.value as SubtitleQcSampleId)}
                className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] px-1.5 text-[10px]"
              >
                {SUBTITLE_QC_SAMPLES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="subqc-load-sample-btn"
                disabled={isEditLocked}
                onClick={handleLoadSample}
                onKeyDown={handleButtonKeyDown}
                onKeyUp={releaseBlockedKey}
                onBlur={releaseBlockedKey}
                onPointerDown={releaseBlockedKey}
                className={`h-[24px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                読込
              </button>
            </div>
          </div>

          {/* Profile / Language / FPS / Snap Frames */}
          <div className="grid grid-cols-2 gap-1.5">
            <div className="flex flex-col gap-0.5">
              <label
                htmlFor="subqc-profile-select"
                className="text-[10px] text-[var(--text-secondary)]"
              >
                配信規格
              </label>
              <select
                id="subqc-profile-select"
                data-testid="subqc-profile-select"
                disabled={isEditLocked}
                value={snapshot.config.profileId}
                onChange={(ev) => {
                  if (isEditLocked) return;
                  const nextProfile = ev.target.value as SubtitleQcProfileId;
                  const spec = SUBTITLE_QC_PROFILE_LIST.find((p) => p.id === nextProfile);
                  const res = subtitleTimingQcActions.updateConfig(
                    projectId,
                    {
                      profileId: nextProfile,
                      languageMode: spec?.defaultLanguageMode ?? snapshot.config.languageMode,
                      snapFrames: spec?.defaultSnapFrames ?? snapshot.config.snapFrames,
                    },
                    storage,
                  );
                  if (!res.ok) reportError(res.error ?? "規格の変更に失敗しました");
                }}
                className="h-[24px] min-w-0 rounded-[2px] border border-[var(--select-border)] px-1 text-[10px]"
              >
                {SUBTITLE_QC_PROFILE_LIST.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-0.5">
              <label
                htmlFor="subqc-fps-select"
                className="text-[10px] text-[var(--text-secondary)]"
              >
                FPS
              </label>
              <select
                id="subqc-fps-select"
                data-testid="subqc-fps-select"
                disabled={isEditLocked}
                value={String(snapshot.config.fps)}
                onChange={(ev) => {
                  if (isEditLocked) return;
                  const nextFps = Number(ev.target.value) as SupportedFps;
                  const res = subtitleTimingQcActions.updateConfig(
                    projectId,
                    { fps: nextFps },
                    storage,
                  );
                  if (!res.ok) reportError(res.error ?? "FPS の変更に失敗しました");
                }}
                className="h-[24px] min-w-0 rounded-[2px] border border-[var(--select-border)] px-1 text-[10px]"
              >
                {SUPPORTED_FPS_LIST.map((fps) => (
                  <option key={fps} value={String(fps)}>
                    {fps} fps
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-0.5">
              <label
                htmlFor="subqc-lang-select"
                className="text-[10px] text-[var(--text-secondary)]"
              >
                言語モード
              </label>
              <select
                id="subqc-lang-select"
                data-testid="subqc-lang-select"
                disabled={isEditLocked}
                value={snapshot.config.languageMode}
                onChange={(ev) => {
                  if (isEditLocked) return;
                  const res = subtitleTimingQcActions.updateConfig(
                    projectId,
                    { languageMode: ev.target.value as SubtitleQcLanguageMode },
                    storage,
                  );
                  if (!res.ok) reportError(res.error ?? "言語モードの変更に失敗しました");
                }}
                className="h-[24px] min-w-0 rounded-[2px] border border-[var(--select-border)] px-1 text-[10px]"
              >
                <option value="ja">日本語 (ja)</option>
                <option value="en">英語 (en)</option>
              </select>
            </div>

            <div className="flex flex-col gap-0.5">
              <label
                htmlFor="subqc-snap-select"
                className="text-[10px] text-[var(--text-secondary)]"
              >
                カット吸着幅 (±f)
              </label>
              <select
                id="subqc-snap-select"
                data-testid="subqc-snap-select"
                disabled={isEditLocked}
                value={String(snapshot.config.snapFrames)}
                onChange={(ev) => {
                  if (isEditLocked) return;
                  const snapFrames = Number(ev.target.value);
                  const res = subtitleTimingQcActions.updateConfig(
                    projectId,
                    { snapFrames: Math.max(0, Math.min(MAX_SNAP_FRAMES, snapFrames)) },
                    storage,
                  );
                  if (!res.ok) reportError(res.error ?? "吸着幅の変更に失敗しました");
                }}
                className="h-[24px] min-w-0 rounded-[2px] border border-[var(--select-border)] px-1 text-[10px]"
              >
                {[0, 1, 2, 3, 4, 5, 6].map((f) => (
                  <option key={f} value={String(f)}>
                    ±{f}f
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Summary KPI strip */}
          {evaluation && (
            <div
              data-testid="subqc-kpi-strip"
              className="grid grid-cols-3 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 text-[10px] tabular-nums"
            >
              <div className="flex flex-col">
                <span className="text-[var(--text-muted)]">重大 / 警告</span>
                <span className="font-semibold">
                  {evaluation.failCount} / {evaluation.warnCount}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[var(--text-muted)]">最大 CPS</span>
                <span className="font-semibold">
                  {Number.isFinite(evaluation.peakCps) ? evaluation.peakCps.toFixed(1) : "—"} /{" "}
                  {evaluation.maxCps.toFixed(1)}
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[var(--text-muted)]">最小隙間</span>
                <span className="font-semibold">{evaluation.minGapMs}ms</span>
              </div>
            </div>
          )}

          {/* Auto-repair action + compare toggle */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="subqc-autorepair-btn"
              disabled={isEditLocked}
              onClick={handleApplyRepair}
              onKeyDown={handleButtonKeyDown}
              onKeyUp={releaseBlockedKey}
              onBlur={releaseBlockedKey}
              onPointerDown={releaseBlockedKey}
              className={`inline-flex h-[26px] flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              <Sparkles className="h-3 w-3 text-[var(--tone-cyan-fg)]" />
              <span>自動整列修復を適用</span>
            </button>
            <button
              type="button"
              data-testid="subqc-compare-toggle"
              aria-pressed={showCompare}
              onClick={() => setShowCompare((v) => !v)}
              className="h-[26px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              比較 {showCompare ? "ON" : "OFF"}
            </button>
          </div>

          {/* Violation counts */}
          {evaluation && evaluation.violations.length > 0 && (
            <div className="flex flex-wrap gap-1 text-[10px]">
              {(
                Object.entries(evaluation.countsByKind) as Array<
                  [keyof typeof VIOLATION_LABEL_JA, number]
                >
              )
                .filter(([, count]) => count > 0)
                .map(([kind, count]) => (
                  <span
                    key={kind}
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[var(--text-secondary)]"
                  >
                    {VIOLATION_LABEL_JA[kind]}: {count}
                  </span>
                ))}
            </div>
          )}

          {/* 2 Live JSX SVGs (ZERO dangerouslySetInnerHTML, strictly theme.css vars) */}
          {evaluation &&
            (() => {
              const width = 640;
              const afterReport =
                showCompare && repairPreview && repairPreview.changedCount > 0
                  ? repairPreview.reportAfter
                  : null;
              const height = afterReport ? 196 : 122;
              const padL = 56;
              const padR = 16;
              const plotW = width - padL - padR;
              const maxEnd = Math.max(
                evaluation.totalDurationMs,
                afterReport?.totalDurationMs ?? 0,
                ...(evaluation.shotCutMs.length > 0 ? evaluation.shotCutMs : [0]),
                1000,
              );
              const sx = (ms: number) =>
                padL + (Math.max(0, Math.min(maxEnd, ms)) / maxEnd) * plotW;
              const rows = afterReport
                ? [
                    { label: "修復前", r: evaluation, yTop: 34 },
                    { label: "修復後", r: afterReport, yTop: 108 },
                  ]
                : [{ label: "現在", r: evaluation, yTop: 34 }];
              return (
                <div
                  data-testid="subqc-timeline-svg"
                  className="w-full overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                >
                  <svg
                    viewBox={`0 0 ${width} ${height}`}
                    role="img"
                    aria-label="字幕タイムライン配置とショットカット図"
                    className="block h-auto w-full"
                  >
                    <rect
                      x={0}
                      y={0}
                      width={width}
                      height={height}
                      rx={4}
                      fill="var(--bg-canvas)"
                      stroke="var(--border-default)"
                      strokeWidth={1}
                    />
                    <text x={12} y={20} fontSize={22} fontWeight={600} fill="var(--text-primary)">
                      {`タイムライン配置 / カット安全帯 (±${evaluation.snapFrames}f)`}
                    </text>
                    {[0, 1, 2, 3, 4].map((t) => {
                      const ms = Math.round((maxEnd * t) / 4);
                      const x = sx(ms);
                      return (
                        <g key={t}>
                          <line
                            x1={x}
                            y1={28}
                            x2={x}
                            y2={height - 22}
                            stroke="var(--border-default)"
                            strokeWidth={1}
                          />
                          <text
                            x={x}
                            y={height - 6}
                            fontSize={16}
                            textAnchor="middle"
                            fill="var(--text-muted)"
                          >
                            {`${(ms / 1000).toFixed(1)}s`}
                          </text>
                        </g>
                      );
                    })}
                    {evaluation.shotCutMs.map((cut) => {
                      const cx = sx(cut);
                      const z0 = sx(cut - evaluation.shotSnapWindowMs);
                      const z1 = sx(cut + evaluation.shotSnapWindowMs);
                      return (
                        <g key={cut}>
                          {evaluation.shotSnapWindowMs > 0 && (
                            <rect
                              x={z0}
                              y={30}
                              width={Math.max(2, z1 - z0)}
                              height={height - 54}
                              fill="var(--tone-cyan-fg)"
                              fillOpacity={0.18}
                            />
                          )}
                          <line
                            x1={cx}
                            y1={30}
                            x2={cx}
                            y2={height - 24}
                            stroke="var(--tone-cyan-fg)"
                            strokeWidth={2}
                            strokeDasharray="6 4"
                          />
                        </g>
                      );
                    })}
                    {rows.map(({ label, r, yTop }) => (
                      <g key={label}>
                        <text
                          x={12}
                          y={yTop + 28}
                          fontSize={16}
                          fontWeight={600}
                          fill="var(--text-muted)"
                        >
                          {label}
                        </text>
                        <rect
                          x={padL}
                          y={yTop + 4}
                          width={plotW}
                          height={38}
                          rx={2}
                          fill="var(--bg-panel)"
                          stroke="var(--border-default)"
                          strokeWidth={1}
                        />
                        {r.cueResults.length === 0 ? (
                          <text
                            x={padL + plotW / 2}
                            y={yTop + 28}
                            fontSize={16}
                            textAnchor="middle"
                            fill="var(--text-muted)"
                          >
                            字幕キューなし
                          </text>
                        ) : (
                          r.cueResults.map((c) => {
                            const x0 = sx(c.startMs);
                            const barW = Math.max(4, sx(c.endMs) - x0);
                            const fill =
                              c.severity === "fail"
                                ? "var(--status-danger)"
                                : c.severity === "warn"
                                  ? "var(--status-warn)"
                                  : "var(--status-ok)";
                            return (
                              <rect
                                key={c.cueId}
                                x={x0}
                                y={c.index % 2 === 0 ? yTop + 7 : yTop + 23}
                                width={barW}
                                height={14}
                                rx={2}
                                fill={fill}
                                fillOpacity={0.9}
                                stroke="var(--bg-canvas)"
                                strokeWidth={1}
                              >
                                <title>{`${c.cueId}: ${c.startMs}-${c.endMs}ms (${c.severity})`}</title>
                              </rect>
                            );
                          })
                        )}
                      </g>
                    ))}
                  </svg>
                </div>
              );
            })()}
          {evaluation &&
            (() => {
              const width = 640;
              const height = 160;
              const padL = 48;
              const padR = 16;
              const padT = 30;
              const padB = 28;
              const plotW = width - padL - padR;
              const plotH = height - padT - padB;
              const finiteCps = evaluation.cueResults
                .map((c) => (Number.isFinite(c.cps) ? c.cps : 0))
                .filter((v) => v >= 0);
              const maxVal = Math.max(evaluation.maxCps * 1.4, ...finiteCps, 1);
              const sy = (v: number) =>
                padT + plotH - (Math.min(maxVal, Math.max(0, v)) / maxVal) * plotH;
              const limitY = sy(evaluation.maxCps);
              return (
                <div
                  data-testid="subqc-cps-svg"
                  className="w-full overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                >
                  <svg
                    viewBox={`0 0 ${width} ${height}`}
                    role="img"
                    aria-label="キュー別 CPS 読字速度棒グラフ"
                    className="block h-auto w-full"
                  >
                    <rect
                      x={0}
                      y={0}
                      width={width}
                      height={height}
                      rx={4}
                      fill="var(--bg-canvas)"
                      stroke="var(--border-default)"
                      strokeWidth={1}
                    />
                    <text x={12} y={20} fontSize={20} fontWeight={600} fill="var(--text-primary)">
                      {`キュー別 CPS 読字速度 (上限 ${evaluation.maxCps.toFixed(1)} CPS)`}
                    </text>
                    <rect
                      x={padL}
                      y={padT}
                      width={plotW}
                      height={plotH}
                      fill="var(--bg-panel)"
                      stroke="var(--border-default)"
                      strokeWidth={1}
                    />
                    {evaluation.cueResults.map((c, i) => {
                      const slotW = plotW / evaluation.cueResults.length;
                      const barW = Math.max(8, Math.min(48, slotW * 0.65));
                      const val = Number.isFinite(c.cps) ? c.cps : maxVal;
                      const yTop = sy(val);
                      const barH = Math.max(2, padT + plotH - yTop);
                      const x = padL + slotW * i + (slotW - barW) / 2;
                      const hasFail = c.violations.some(
                        (v) => v.kind === "cps_exceeded" && v.severity === "fail",
                      );
                      const hasWarn = c.violations.some(
                        (v) => v.kind === "cps_exceeded" && v.severity === "warn",
                      );
                      const fill = hasFail
                        ? "var(--status-danger)"
                        : hasWarn
                          ? "var(--status-warn)"
                          : "var(--accent-focus)";
                      const lbl = Number.isFinite(c.cps) ? c.cps.toFixed(1) : "—";
                      return (
                        <g key={c.cueId}>
                          <rect x={x} y={yTop} width={barW} height={barH} rx={2} fill={fill}>
                            <title>{`${c.cueId}: ${lbl} CPS`}</title>
                          </rect>
                          <text
                            x={x + barW / 2}
                            y={height - 10}
                            fontSize={16}
                            textAnchor="middle"
                            fill="var(--text-muted)"
                          >
                            {`#${i + 1}`}
                          </text>
                        </g>
                      );
                    })}
                    <line
                      x1={padL}
                      y1={limitY}
                      x2={padL + plotW}
                      y2={limitY}
                      stroke="var(--status-danger)"
                      strokeWidth={2}
                      strokeDasharray="6 4"
                    />
                    <text
                      x={padL - 4}
                      y={limitY + 5}
                      fontSize={16}
                      textAnchor="end"
                      fill="var(--status-danger)"
                    >
                      {evaluation.maxCps.toFixed(1)}
                    </text>
                  </svg>
                </div>
              );
            })()}

          {/* 4-format export + JSON import */}
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="subqc-export-json"
              disabled={isParentDisabled}
              onClick={(ev) => {
                if (consumeBlockedKeyClick(ev)) return;
                if (isParentDisabled) return;
                const res = exportSubtitleQcPackJson(snapshot.config);
                if (!res.ok) {
                  reportError(res.error);
                  return;
                }
                if (
                  triggerDownload(
                    res.value,
                    "application/json;charset=utf-8",
                    "subtitle-timing-qc-pack.json",
                  )
                ) {
                  reportOk("JSON 字幕 QC パックを書き出しました");
                }
              }}
              onKeyDown={handleButtonKeyDown}
              onKeyUp={releaseBlockedKey}
              onBlur={releaseBlockedKey}
              onPointerDown={releaseBlockedKey}
              className={`inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              <FileJson className="h-3 w-3" />
              <span>JSON 書出</span>
            </button>
            <button
              type="button"
              data-testid="subqc-export-csv"
              disabled={isParentDisabled || !evaluation}
              onClick={(ev) => {
                if (consumeBlockedKeyClick(ev)) return;
                if (isParentDisabled || !evaluation) return;
                if (
                  triggerDownload(
                    exportSubtitleQcCsv(evaluation),
                    "text/csv;charset=utf-8",
                    "subtitle-timing-qc.csv",
                  )
                ) {
                  reportOk("キュー検査表 CSV を書き出しました");
                }
              }}
              onKeyDown={handleButtonKeyDown}
              onKeyUp={releaseBlockedKey}
              onBlur={releaseBlockedKey}
              onPointerDown={releaseBlockedKey}
              className={`inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              <FileSpreadsheet className="h-3 w-3" />
              <span>CSV 書出</span>
            </button>
            <button
              type="button"
              data-testid="subqc-export-md"
              disabled={isParentDisabled || !evaluation}
              onClick={(ev) => {
                if (consumeBlockedKeyClick(ev)) return;
                if (isParentDisabled || !evaluation) return;
                if (
                  triggerDownload(
                    exportSubtitleQcMarkdown(snapshot.config, evaluation),
                    "text/markdown;charset=utf-8",
                    "subtitle-timing-qc-spec.md",
                  )
                ) {
                  reportOk("仕様書 Markdown を書き出しました");
                }
              }}
              onKeyDown={handleButtonKeyDown}
              onKeyUp={releaseBlockedKey}
              onBlur={releaseBlockedKey}
              onPointerDown={releaseBlockedKey}
              className={`inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              <FileText className="h-3 w-3" />
              <span>仕様書 MD</span>
            </button>
            <button
              type="button"
              data-testid="subqc-export-svg"
              disabled={isParentDisabled || !timelineSvg}
              onClick={(ev) => {
                if (consumeBlockedKeyClick(ev)) return;
                if (isParentDisabled || !timelineSvg) return;
                if (
                  triggerDownload(
                    timelineSvg,
                    "image/svg+xml;charset=utf-8",
                    "subtitle-timing-qc.svg",
                  )
                ) {
                  reportOk("タイムライン図 SVG を書き出しました");
                }
              }}
              onKeyDown={handleButtonKeyDown}
              onKeyUp={releaseBlockedKey}
              onBlur={releaseBlockedKey}
              onPointerDown={releaseBlockedKey}
              className={`inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
            >
              <ImageIcon className="h-3 w-3" />
              <span>SVG 書出</span>
            </button>
          </div>

          <button
            type="button"
            data-testid="subqc-open-import"
            disabled={isEditLocked}
            onClick={(ev) => {
              if (consumeBlockedKeyClick(ev)) return;
              if (isEditLocked) return;
              setImportOpen((prev) => !prev);
            }}
            onKeyDown={handleButtonKeyDown}
            onKeyUp={releaseBlockedKey}
            onBlur={releaseBlockedKey}
            onPointerDown={releaseBlockedKey}
            className={`inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
          >
            <Upload className="h-3 w-3" />
            <span>JSON パック読込</span>
          </button>

          {importOpen && (
            <div
              data-testid="subqc-import-drawer"
              className="flex flex-col gap-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] p-2"
            >
              <button
                type="button"
                data-testid="subqc-choose-file-btn"
                disabled={isEditLocked}
                onClick={(ev) => {
                  if (consumeBlockedKeyClick(ev)) return;
                  if (isEditLocked) return;
                  fileInputRef.current?.click();
                }}
                onKeyDown={handleButtonKeyDown}
                onKeyUp={releaseBlockedKey}
                onBlur={releaseBlockedKey}
                onPointerDown={releaseBlockedKey}
                className={`inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                <Download className="h-3 w-3" />
                <span>JSON ファイルを選択</span>
              </button>
              <textarea
                data-testid="subqc-import-textarea"
                aria-label="字幕 QC パック JSON 貼り付け"
                rows={3}
                disabled={isEditLocked}
                value={importText}
                onChange={(ev) => setImportText(ev.target.value)}
                placeholder="JSON パックを貼り付け..."
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 text-[10px] text-[var(--text-primary)]"
              />
              <button
                type="button"
                data-testid="subqc-import-apply"
                disabled={isEditLocked}
                onClick={handleImportText}
                onKeyDown={handleButtonKeyDown}
                onKeyUp={releaseBlockedKey}
                onBlur={releaseBlockedKey}
                onPointerDown={releaseBlockedKey}
                className={`h-[24px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CLASS}`}
              >
                取り込みを適用
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
