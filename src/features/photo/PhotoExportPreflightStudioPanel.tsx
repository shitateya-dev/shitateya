import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Redo2,
  RotateCcw,
  ShieldAlert,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  EXPORT_COLOR_SPACES,
  EXPORT_FORMATS,
  EXPORT_PROFILES,
  EXPORT_SAMPLE_PRESETS,
  type ExportBitDepth,
  type ExportColorSpace,
  type ExportFileFormat,
  type ExportProfileId,
  type ExportSampleId,
  evaluatePhotoExportPreflight,
  exportPreflightCsv,
  exportPreflightJson,
  exportPreflightMarkdown,
  exportPreflightSvg,
  importPreflightPackJson,
  PACK_MAX_UTF8_BYTES,
  type PhotoExportPreflightConfig,
  validatePreflightConfigStrict,
} from "./photoExportPreflightEngine";
import {
  clearScopeQuarantine,
  clearTopLevelCorruption,
  commitPreflightConfig,
  encodePreflightScopeKey,
  redoPreflightConfig,
  undoPreflightConfig,
  usePhotoExportPreflightSnapshot,
} from "./photoExportPreflightStore";

export interface PhotoExportPreflightStudioPanelProps {
  projectId?: string | null;
  sourceWidthPx?: number;
  sourceHeightPx?: number;
  disabled?: boolean;
  defaultOpen?: boolean;
  blobRevokeGraceMs?: number;
}

interface ConfirmModalState {
  readonly kind: "clear_top" | "clear_scope" | "reset_default";
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
}

interface NumberDrafts {
  sourceWidthPx: string;
  sourceHeightPx: string;
  targetWidthPx: string;
  targetHeightPx: string;
  usmAmountPct: string;
  usmRadiusPx: string;
  usmThreshold: string;
  qualityPct: string;
}

function makeDrafts(c: PhotoExportPreflightConfig): NumberDrafts {
  return {
    sourceWidthPx: String(c.sourceWidthPx),
    sourceHeightPx: String(c.sourceHeightPx),
    targetWidthPx: String(c.targetWidthPx),
    targetHeightPx: String(c.targetHeightPx),
    usmAmountPct: String(c.usmAmountPct),
    usmRadiusPx: String(c.usmRadiusPx),
    usmThreshold: String(c.usmThreshold),
    qualityPct: String(c.qualityPct),
  };
}

function isValidBlobDownloadUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length === 0) return false;
  if (!url.startsWith("blob:")) return false;
  for (let i = 0; i < url.length; i += 1) {
    const c = url.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) return false;
  }
  try {
    return new URL(url).protocol === "blob:";
  } catch {
    return false;
  }
}

function sanitizeDownloadFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[\r\n\t]/g, "")
    .replace(/^\.+|\.+$/g, "")
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 80) : "photo-export-preflight";
}

function isBlockedActivationKey(e: KeyboardEvent<HTMLElement>): boolean {
  const native = e.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
  if (native.isComposing || e.key === "Process" || native.keyCode === 229) return true;
  if (e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  return false;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

export function PhotoExportPreflightStudioPanel({
  projectId,
  sourceWidthPx,
  sourceHeightPx,
  disabled = false,
  defaultOpen = false,
  blobRevokeGraceMs = 1500,
}: PhotoExportPreflightStudioPanelProps) {
  const idPrefix = useId();
  const contentId = `${idPrefix}-content`;
  const alertId = `${idPrefix}-alert`;
  const statusId = `${idPrefix}-status`;
  const labelErrId = `${idPrefix}-label-err`;

  const scopeKey = useMemo(() => encodePreflightScopeKey(projectId), [projectId]);
  const snap = usePhotoExportPreflightSnapshot(projectId);
  const { config, scopeQuarantined, topLevelCorrupted } = snap;
  const isProtected = scopeQuarantined || topLevelCorrupted;
  const isEditLocked = disabled || isProtected;

  const [open, setOpen] = useState(defaultOpen);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);
  const [opError, setOpError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [importText, setImportText] = useState("");
  const [drafts, setDrafts] = useState<NumberDrafts>(() => makeDrafts(config));
  const [labelDraft, setLabelDraft] = useState(config.jobLabel);

  // Refs for strict async / race / lock management
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const disabledRef = useRef(disabled);
  const protectedRef = useRef(isProtected);
  const scopeKeyRef = useRef(scopeKey);
  const projectIdRef = useRef(projectId);
  openRef.current = open;
  disabledRef.current = disabled;
  protectedRef.current = isProtected;
  scopeKeyRef.current = scopeKey;
  projectIdRef.current = projectId;

  const activeReaderRef = useRef<FileReader | null>(null);
  const readerGenRef = useRef(0);
  const selfAbortedReadersRef = useRef(new WeakSet<FileReader>());
  const lockedConfirmActionsRef = useRef(new WeakSet<ConfirmModalState>());
  const pendingBlobsRef = useRef<Array<{ url: string; timerId: ReturnType<typeof setTimeout> }>>(
    [],
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const blockedKeyTargetRef = useRef<EventTarget | null>(null);

  const abortActiveReader = useCallback(() => {
    readerGenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      selfAbortedReadersRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // ignore finished reader abort
      }
    }
  }, []);

  const revokeAllPendingBlobs = useCallback(() => {
    const items = pendingBlobsRef.current;
    pendingBlobsRef.current = [];
    for (const item of items) {
      clearTimeout(item.timerId);
      if (isValidBlobDownloadUrl(item.url)) {
        try {
          URL.revokeObjectURL(item.url);
        } catch {
          // ignore revoke error
        }
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      revokeAllPendingBlobs();
    };
  }, [abortActiveReader, revokeAllPendingBlobs]);

  // Reset transient states on scope switch
  const prevScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      abortActiveReader();
      setConfirmModal(null);
      setOpError(null);
      setStatusMsg(null);
      setLabelError(null);
      setImportText("");
      setDrafts(makeDrafts(config));
      setLabelDraft(config.jobLabel);
    }
  }, [abortActiveReader, config, scopeKey]);

  // Sync drafts when config changes externally (Undo/Redo/Preset/Import)
  const syncToken = JSON.stringify(config);
  const prevSyncTokenRef = useRef(syncToken);
  useEffect(() => {
    if (prevSyncTokenRef.current !== syncToken) {
      prevSyncTokenRef.current = syncToken;
      setDrafts(makeDrafts(config));
      setLabelDraft(config.jobLabel);
      setLabelError(null);
    }
  }, [config, syncToken]);

  // Abort reader & clear blocked target on protected / disabled transitions
  useEffect(() => {
    if (isProtected || disabled || !open) {
      abortActiveReader();
    }
  }, [abortActiveReader, disabled, isProtected, open]);

  // LIFO Escape modal stacking (global shortcut stack, no direct keydown listener)
  useEffect(() => {
    if (!confirmModal) return;
    return registerModalEscapeHandler(() => {
      setConfirmModal(null);
    });
  }, [confirmModal]);

  const evaluation = useMemo(() => evaluatePhotoExportPreflight(config), [config]);

  // Keyboard guards (never call preventDefault; clear on keyup/blur/pointerdown)
  const handleGuardKeyDown = useCallback((e: KeyboardEvent<HTMLElement>) => {
    if (isBlockedActivationKey(e)) {
      blockedKeyTargetRef.current = e.currentTarget;
    } else {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const clearBlockedKey = useCallback((e?: { currentTarget: EventTarget | null }) => {
    if (!e || blockedKeyTargetRef.current === e.currentTarget) {
      blockedKeyTargetRef.current = null;
    }
  }, []);

  const consumeBlockedKeyClick = useCallback((target: EventTarget | null): boolean => {
    if (blockedKeyTargetRef.current && blockedKeyTargetRef.current === target) {
      blockedKeyTargetRef.current = null;
      return true;
    }
    return false;
  }, []);

  const applyConfigUpdate = useCallback(
    (next: PhotoExportPreflightConfig, successText?: string) => {
      if (disabledRef.current || protectedRef.current) return;
      const res = commitPreflightConfig(projectIdRef.current, next);
      if (!res.ok) {
        setOpError(res.error ?? "設定を保存できませんでした。");
        setStatusMsg(null);
        return;
      }
      setOpError(null);
      if (successText) setStatusMsg(successText);
    },
    [],
  );

  const handleCommitNumberField = useCallback(
    (field: keyof NumberDrafts, rawStr: string) => {
      setDrafts((prev) => ({ ...prev, [field]: rawStr }));
      if (rawStr.trim() === "") return;
      const num = Number(rawStr);
      if (!Number.isFinite(num)) {
        setOpError("数値を正しく入力してください。");
        return;
      }
      const next: PhotoExportPreflightConfig = {
        ...config,
        sampleId: "custom",
        [field]: num,
      };
      const check = validatePreflightConfigStrict(next);
      if (!check.ok) {
        setOpError(check.error);
        return;
      }
      applyConfigUpdate(check.config);
    },
    [applyConfigUpdate, config],
  );

  const handleLabelChange = useCallback(
    (rawStr: string) => {
      setLabelDraft(rawStr);
      const next: PhotoExportPreflightConfig = { ...config, jobLabel: rawStr };
      const check = validatePreflightConfigStrict(next);
      if (!check.ok) {
        setLabelError(check.error);
        setOpError(check.error);
        return;
      }
      setLabelError(null);
      applyConfigUpdate(check.config);
    },
    [applyConfigUpdate, config],
  );

  const handleApplySample = useCallback(
    (sampleId: ExportSampleId) => {
      const preset = EXPORT_SAMPLE_PRESETS.find((s) => s.id === sampleId);
      if (!preset) return;
      applyConfigUpdate({ ...preset.config }, `見本「${preset.label}」を適用しました。`);
    },
    [applyConfigUpdate],
  );

  const handleSyncCanvasDimensions = useCallback(() => {
    if (
      typeof sourceWidthPx !== "number" ||
      typeof sourceHeightPx !== "number" ||
      !Number.isFinite(sourceWidthPx) ||
      !Number.isFinite(sourceHeightPx)
    ) {
      return;
    }
    const w = Math.max(64, Math.min(20000, Math.round(sourceWidthPx)));
    const h = Math.max(64, Math.min(20000, Math.round(sourceHeightPx)));
    applyConfigUpdate(
      { ...config, sampleId: "custom", sourceWidthPx: w, sourceHeightPx: h },
      `元画像寸法を ${w}×${h}px に同期しました。`,
    );
  }, [applyConfigUpdate, config, sourceHeightPx, sourceWidthPx]);

  const handleUndo = useCallback(() => {
    if (disabledRef.current || protectedRef.current) return;
    const res = undoPreflightConfig(projectIdRef.current);
    if (!res.ok) {
      setOpError(res.error ?? "元に戻せませんでした。");
      return;
    }
    setOpError(null);
    setStatusMsg("1 段階元に戻しました。");
  }, []);

  const handleRedo = useCallback(() => {
    if (disabledRef.current || protectedRef.current) return;
    const res = redoPreflightConfig(projectIdRef.current);
    if (!res.ok) {
      setOpError(res.error ?? "やり直せませんでした。");
      return;
    }
    setOpError(null);
    setStatusMsg("1 段階やり直しました。");
  }, []);

  const handleExportDownload = useCallback(
    (kind: "json" | "csv" | "md" | "svg") => {
      if (disabledRef.current || protectedRef.current) return;
      let content = "";
      let mime = "text/plain;charset=utf-8";
      let ext = "txt";
      if (kind === "json") {
        content = exportPreflightJson(evaluation);
        mime = "application/json;charset=utf-8";
        ext = "json";
      } else if (kind === "csv") {
        content = exportPreflightCsv(evaluation);
        mime = "text/csv;charset=utf-8";
        ext = "csv";
      } else if (kind === "md") {
        content = exportPreflightMarkdown(evaluation);
        mime = "text/markdown;charset=utf-8";
        ext = "md";
      } else {
        content = exportPreflightSvg(evaluation);
        mime = "image/svg+xml;charset=utf-8";
        ext = "svg";
      }

      let url: string | null = null;
      let urlValid = false;
      try {
        const blob = new Blob([content], { type: mime });
        url = URL.createObjectURL(blob);
        if (!isValidBlobDownloadUrl(url)) {
          // Do NOT call click() or revokeObjectURL() on invalid URL; preserve existing alert
          setOpError((prev) => prev ?? "ダウンロード用 URL の検証に失敗しました。");
          return;
        }
        urlValid = true;
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `${sanitizeDownloadFilename(config.jobLabel)}.${ext}`;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        try {
          anchor.click();
        } finally {
          anchor.remove();
        }
        setStatusMsg(`${ext.toUpperCase()} ファイルを書き出しました。`);
      } catch {
        // Do NOT overwrite an existing alert; surface safe status fallback
        setOpError((prev) => prev ?? "ファイルの書き出しに失敗しました。");
      } finally {
        if (urlValid && url) {
          const validUrl = url;
          const timerId = setTimeout(() => {
            pendingBlobsRef.current = pendingBlobsRef.current.filter(
              (item) => item.url !== validUrl,
            );
            if (isValidBlobDownloadUrl(validUrl)) {
              try {
                URL.revokeObjectURL(validUrl);
              } catch {
                // ignore revoke failures
              }
            }
          }, blobRevokeGraceMs);
          pendingBlobsRef.current.push({ url: validUrl, timerId });
        }
      }
    },
    [blobRevokeGraceMs, config.jobLabel, evaluation],
  );

  const handleImportPackText = useCallback(() => {
    if (disabledRef.current || protectedRef.current) return;
    const res = importPreflightPackJson(importText);
    if (!res.ok) {
      setOpError(res.error);
      setStatusMsg(null);
      return;
    }
    const commitRes = commitPreflightConfig(projectIdRef.current, res.config);
    if (!commitRes.ok) {
      setOpError(commitRes.error ?? "取り込み結果を保存できませんでした。");
      setStatusMsg(null);
      return;
    }
    setOpError(null);
    setImportText("");
    setStatusMsg("書き出しプリフライトパックを取り込みました。");
  }, [importText]);

  const handleFileChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      // Stash selectedFile BEFORE abortActiveReader() / input reset
      const selectedFile = e.currentTarget.files?.[0] ?? null;
      e.currentTarget.value = "";
      if (!selectedFile) return;

      abortActiveReader();

      if (disabledRef.current || protectedRef.current || !openRef.current) {
        return;
      }
      if (selectedFile.size === 0) {
        setOpError("空のファイル（0 B）は取り込めません。");
        setStatusMsg(null);
        return;
      }
      if (selectedFile.size > PACK_MAX_UTF8_BYTES) {
        setOpError(
          `ファイルサイズが上限（${PACK_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
        );
        setStatusMsg(null);
        return;
      }

      const myGen = readerGenRef.current;
      const myScope = scopeKeyRef.current;
      const myProjectId = projectIdRef.current;
      const reader = new FileReader();
      activeReaderRef.current = reader;

      const isStale = () =>
        !mountedRef.current ||
        myGen !== readerGenRef.current ||
        scopeKeyRef.current !== myScope ||
        projectIdRef.current !== myProjectId ||
        disabledRef.current ||
        protectedRef.current ||
        !openRef.current;

      reader.onload = () => {
        if (selfAbortedReadersRef.current.has(reader) || isStale()) return;
        const result = reader.result;
        if (typeof result !== "string") {
          setOpError("ファイルの読み込み形式が不正です。");
          return;
        }
        const parsed = importPreflightPackJson(result);
        if (!parsed.ok) {
          setOpError(parsed.error);
          setStatusMsg(null);
          return;
        }
        const commitRes = commitPreflightConfig(myProjectId, parsed.config);
        if (!commitRes.ok) {
          setOpError(commitRes.error ?? "取り込み結果を保存できませんでした。");
          setStatusMsg(null);
          return;
        }
        setOpError(null);
        setStatusMsg("JSON ファイルを取り込みました。");
      };
      reader.onerror = () => {
        if (selfAbortedReadersRef.current.has(reader) || isStale()) return;
        setOpError("ファイルの読み込みに失敗しました。");
        setStatusMsg(null);
      };
      reader.onabort = () => {
        // Intentional self-abort must never emit fake error alerts
      };
      reader.onloadend = () => {
        if (activeReaderRef.current === reader) {
          activeReaderRef.current = null;
        }
      };

      try {
        reader.readAsText(selectedFile, "utf-8");
      } catch {
        if (activeReaderRef.current === reader) activeReaderRef.current = null;
        if (!isStale()) setOpError("ファイルの読み取り開始に失敗しました。");
      }
    },
    [abortActiveReader],
  );

  const handleConfirmAction = useCallback(() => {
    if (!confirmModal) return;
    if (disabledRef.current) return;
    if (lockedConfirmActionsRef.current.has(confirmModal)) return;
    lockedConfirmActionsRef.current.add(confirmModal);

    const actionKind = confirmModal.kind;
    if (actionKind === "clear_top") {
      const res = clearTopLevelCorruption();
      setConfirmModal(null);
      if (!res.ok) {
        setOpError(res.error ?? "破損データの解除に失敗しました。");
        return;
      }
      setOpError(null);
      setStatusMsg("破損領域を解除し、初期状態へ復旧しました。");
      return;
    }
    if (actionKind === "clear_scope") {
      const res = clearScopeQuarantine(projectIdRef.current);
      setConfirmModal(null);
      if (!res.ok) {
        setOpError(res.error ?? "隔離の解除に失敗しました。");
        return;
      }
      setOpError(null);
      setStatusMsg("この作品の隔離を解除し、初期状態へ復旧しました。");
      return;
    }
    const preset = EXPORT_SAMPLE_PRESETS[0].config;
    const res = commitPreflightConfig(projectIdRef.current, { ...preset });
    setConfirmModal(null);
    if (!res.ok) {
      setOpError(res.error ?? "初期化に失敗しました。");
      return;
    }
    setOpError(null);
    setStatusMsg("標準 Web AVIF 設定へ初期化しました。");
  }, [confirmModal]);

  // Single exclusive role="alert" priority: opError -> topLevelCorrupted -> scopeQuarantined -> null
  const activeAlertText =
    opError ??
    (topLevelCorrupted
      ? (snap.lastError ?? "保存領域全体が破損しています。確認操作で復旧してください。")
      : scopeQuarantined
        ? (snap.lastError ?? "この作品の保存データは隔離されています。確認操作で復旧してください。")
        : null);

  const statusToneClass =
    evaluation.status === "pass"
      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
      : evaluation.status === "warn"
        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
        : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";

  const statusLabel =
    evaluation.status === "pass"
      ? "合格 PASS"
      : evaluation.status === "warn"
        ? "警告 WARN"
        : "不合格 FAIL";

  // SVG plot coordinates (rendered safely as React JSX using theme.css tokens)
  const edgeW = 280;
  const edgeH = 120;
  const edgePadL = 26;
  const edgePadR = 10;
  const edgePadT = 18;
  const edgePadB = 18;
  const edgePlotW = edgeW - edgePadL - edgePadR;
  const edgePlotH = edgeH - edgePadT - edgePadB;
  const mapEdgeX = (x: number) => edgePadL + ((x + 10) / 20) * edgePlotW;
  const mapEdgeY = (y: number) => edgePadT + (1 - Math.max(0, Math.min(1, y))) * edgePlotH;
  const haloBandHalf = (evaluation.profile.haloWarnPct / 100) * 0.5;
  const inPolyline = evaluation.edgeProfile
    .map((p) => `${mapEdgeX(p.x).toFixed(1)},${mapEdgeY(p.input).toFixed(1)}`)
    .join(" ");
  const outPolyline = evaluation.edgeProfile
    .map((p) => `${mapEdgeX(p.x).toFixed(1)},${mapEdgeY(p.displayOutput).toFixed(1)}`)
    .join(" ");
  const maxEstKiB = Math.max(1, ...evaluation.formatEstimates.map((f) => f.estimatedKiB));

  const guardedButtonProps = {
    // Do NOT clear on keyup: browsers fire keydown -> keyup -> click for Space on <button>.
    onKeyDown: handleGuardKeyDown,
    onBlur: clearBlockedKey,
    onPointerDown: clearBlockedKey,
  };

  return (
    <div
      data-testid="photo-export-preflight-panel"
      className="mt-2 min-w-0 max-w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
    >
      {/* Collapsible Header */}
      <button
        type="button"
        data-testid="photo-export-preflight-toggle"
        aria-expanded={open}
        aria-controls={contentId}
        {...guardedButtonProps}
        onClick={(e: MouseEvent<HTMLButtonElement>) => {
          if (consumeBlockedKeyClick(e.currentTarget)) return;
          setOpen((prev) => !prev);
        }}
        className="flex w-full min-w-0 items-center justify-between gap-1 bg-[var(--bg-surface)] px-2 py-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-focus)]"
      >
        <span className="flex min-w-0 items-center gap-1 break-words">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <span>書き出し前チェック</span>
        </span>
        <span
          data-testid="photo-export-preflight-badge"
          className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${statusToneClass}`}
        >
          {statusLabel}
        </span>
      </button>

      {/* Always-visible Quarantine / Corruption Banner (even when collapsed or disabled) */}
      {isProtected && (
        <div
          data-testid="photo-export-preflight-quarantine-banner"
          className="flex flex-col gap-1 border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-2 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <div className="flex items-start gap-1">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">
              {topLevelCorrupted
                ? "保存領域全体が破損しています。通常編集を停止しています。"
                : "この作品の保存データが隔離されています。他作品は影響を受けません。"}
            </span>
          </div>
          <button
            type="button"
            data-testid="photo-export-preflight-quarantine-clear-btn"
            disabled={disabled}
            {...guardedButtonProps}
            onClick={(e) => {
              if (consumeBlockedKeyClick(e.currentTarget) || disabledRef.current) return;
              setConfirmModal({
                kind: topLevelCorrupted ? "clear_top" : "clear_scope",
                title: topLevelCorrupted
                  ? "破損領域を解除しますか？"
                  : "作品の隔離を解除しますか？",
                description: topLevelCorrupted
                  ? "通常キーと隔離キーの両方を初期化し、既定設定へ復旧します。"
                  : "この作品の隔離データを破棄し、既定設定へ復旧します。他作品は保持されます。",
                confirmLabel: "解除して復旧",
              });
            }}
            className={`self-start rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            隔離を解除
          </button>
        </div>
      )}

      {/* Single Exclusive role="alert" (0 rendered when healthy & no error) */}
      {activeAlertText && (
        <div
          id={alertId}
          role="alert"
          data-testid="photo-export-preflight-alert"
          className="border-t border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] break-words text-[var(--btn-danger-fg)]"
        >
          {activeAlertText}
        </div>
      )}

      {/* Status notification (separated from role="alert") */}
      {statusMsg && !activeAlertText && (
        <div
          id={statusId}
          role="status"
          data-testid="photo-export-preflight-status"
          className="border-t border-[var(--border-subtle)] bg-[var(--toast-info-bg)] px-2 py-1 text-[10px] break-words text-[var(--tone-blue-fg)]"
        >
          {statusMsg}
        </div>
      )}

      {/* Collapsible Body */}
      {open && (
        <div
          id={contentId}
          data-testid="photo-export-preflight-body"
          className="min-w-0 space-y-2 border-t border-[var(--border-subtle)] p-2 text-[10px]"
        >
          {/* Toolbar: Undo / Redo / Sync / Reset */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="photo-export-preflight-undo-btn"
              disabled={isEditLocked || !snap.canUndo}
              {...guardedButtonProps}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget)) return;
                handleUndo();
              }}
              className={`inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Undo2 className="h-3 w-3 shrink-0" />
              <span>戻す ({snap.undoCount})</span>
            </button>
            <button
              type="button"
              data-testid="photo-export-preflight-redo-btn"
              disabled={isEditLocked || !snap.canRedo}
              {...guardedButtonProps}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget)) return;
                handleRedo();
              }}
              className={`inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Redo2 className="h-3 w-3 shrink-0" />
              <span>進む ({snap.redoCount})</span>
            </button>
            {typeof sourceWidthPx === "number" && typeof sourceHeightPx === "number" && (
              <button
                type="button"
                data-testid="photo-export-preflight-sync-dims-btn"
                disabled={isEditLocked}
                {...guardedButtonProps}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  handleSyncCanvasDimensions();
                }}
                className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                キャンバス同期
              </button>
            )}
            <button
              type="button"
              data-testid="photo-export-preflight-reset-btn"
              disabled={isEditLocked}
              {...guardedButtonProps}
              onClick={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget)) return;
                setConfirmModal({
                  kind: "reset_default",
                  title: "標準設定へ初期化しますか？",
                  description: "現在の書き出し前チェック設定を Web AVIF 既定見本に戻します。",
                  confirmLabel: "初期化",
                });
              }}
              className={`inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <RotateCcw className="h-3 w-3 shrink-0" />
              <span>初期化</span>
            </button>
          </div>

          {/* 6 Pro Sample Presets */}
          <div className="space-y-1">
            <label
              htmlFor={`${idPrefix}-sample`}
              className="block text-[10px] text-[var(--text-secondary)]"
            >
              代表見本（6 種）
            </label>
            <select
              id={`${idPrefix}-sample`}
              data-testid="photo-export-preflight-sample-select"
              disabled={isEditLocked}
              value={config.sampleId}
              {...guardedButtonProps}
              onChange={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget)) return;
                const val = e.currentTarget.value;
                if (val !== "custom") handleApplySample(val as ExportSampleId);
              }}
              className="w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-1 text-[10px] text-[var(--select-fg)]"
            >
              <option value="custom">カスタム</option>
              {EXPORT_SAMPLE_PRESETS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          {/* Job Label */}
          <div className="space-y-1">
            <label
              htmlFor={`${idPrefix}-label`}
              className="block text-[10px] text-[var(--text-secondary)]"
            >
              ジョブラベル
            </label>
            <input
              id={`${idPrefix}-label`}
              type="text"
              data-testid="photo-export-preflight-label-input"
              disabled={isEditLocked}
              aria-invalid={labelError !== null}
              aria-describedby={labelError ? labelErrId : undefined}
              value={labelDraft}
              onChange={(e) => handleLabelChange(e.currentTarget.value)}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            {labelError && (
              <p id={labelErrId} className="text-[10px] text-[var(--btn-danger-fg)]">
                {labelError}
              </p>
            )}
          </div>

          {/* Output Profile Select */}
          <div className="space-y-1">
            <label
              htmlFor={`${idPrefix}-profile`}
              className="block text-[10px] text-[var(--text-secondary)]"
            >
              出力用途プロファイル
            </label>
            <select
              id={`${idPrefix}-profile`}
              data-testid="photo-export-preflight-profile-select"
              disabled={isEditLocked}
              value={config.profileId}
              {...guardedButtonProps}
              onChange={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget)) return;
                applyConfigUpdate({
                  ...config,
                  sampleId: "custom",
                  profileId: e.currentTarget.value as ExportProfileId,
                });
              }}
              className="w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-1 text-[10px] text-[var(--select-fg)]"
            >
              {EXPORT_PROFILES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <p className="break-words text-[10px] text-[var(--text-muted)]">
              {evaluation.profile.description}
            </p>
          </div>

          {/* Dimensions Grid */}
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                ["sourceWidthPx", "元幅 (px)", 64, 20000],
                ["sourceHeightPx", "元高さ (px)", 64, 20000],
                ["targetWidthPx", "出力幅 (px)", 16, 20000],
                ["targetHeightPx", "出力高さ (px)", 16, 20000],
              ] as const
            ).map(([field, lbl, min, max]) => (
              <label
                key={field}
                className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]"
              >
                <span>{lbl}</span>
                <input
                  type="number"
                  min={min}
                  max={max}
                  step={1}
                  disabled={isEditLocked}
                  data-testid={`photo-export-preflight-${field}`}
                  value={drafts[field]}
                  onChange={(e) => handleCommitNumberField(field, e.currentTarget.value)}
                  className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 font-mono text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
            ))}
          </div>

          <div className="flex flex-wrap justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[10px] tabular-nums">
            <span>倍率 {evaluation.scaleRatio.toFixed(2)}x</span>
            <span>歪み {evaluation.aspectDriftPct.toFixed(2)}%</span>
            <span>{evaluation.nyquistAliasRisk ? "エイリアス注意" : "縮小安全"}</span>
          </div>

          {/* USM Sharpening Controls */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-semibold">
              <span>出力シャープニング (USM)</span>
              <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                ハロ {evaluation.haloOvershootPct.toFixed(1)}% / 白飛び{" "}
                {evaluation.highlightClipPct.toFixed(1)}%
              </span>
            </div>
            <label className="block space-y-0.5">
              <div className="flex justify-between text-[10px] text-[var(--text-secondary)]">
                <span>適用量</span>
                <span className="font-mono tabular-nums">{config.usmAmountPct}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={500}
                step={1}
                disabled={isEditLocked}
                data-testid="photo-export-preflight-usmAmountPct"
                value={config.usmAmountPct}
                onChange={(e) => handleCommitNumberField("usmAmountPct", e.currentTarget.value)}
                className="st-range w-full"
              />
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>半径 (px)</span>
                <input
                  type="number"
                  min={0.1}
                  max={10}
                  step={0.1}
                  disabled={isEditLocked}
                  data-testid="photo-export-preflight-usmRadiusPx"
                  value={drafts.usmRadiusPx}
                  onChange={(e) => handleCommitNumberField("usmRadiusPx", e.currentTarget.value)}
                  className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 font-mono text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
              <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                <span>しきい値</span>
                <input
                  type="number"
                  min={0}
                  max={64}
                  step={1}
                  disabled={isEditLocked}
                  data-testid="photo-export-preflight-usmThreshold"
                  value={drafts.usmThreshold}
                  onChange={(e) => handleCommitNumberField("usmThreshold", e.currentTarget.value)}
                  className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 font-mono text-[10px] text-[var(--text-primary)] tabular-nums"
                />
              </label>
            </div>
          </div>

          {/* Color Space & Metadata Checkboxes */}
          <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
            <label
              htmlFor={`${idPrefix}-cs`}
              className="block text-[10px] text-[var(--text-secondary)]"
            >
              色空間（色域カバー率 {evaluation.gamutCoveragePct.toFixed(1)}%）
            </label>
            <select
              id={`${idPrefix}-cs`}
              data-testid="photo-export-preflight-colorspace-select"
              disabled={isEditLocked}
              value={config.targetColorSpace}
              {...guardedButtonProps}
              onChange={(e) => {
                if (consumeBlockedKeyClick(e.currentTarget)) return;
                applyConfigUpdate({
                  ...config,
                  sampleId: "custom",
                  targetColorSpace: e.currentTarget.value as ExportColorSpace,
                });
              }}
              className="w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 py-1 text-[10px] text-[var(--select-fg)]"
            >
              {EXPORT_COLOR_SPACES.map((cs) => (
                <option key={cs.id} value={cs.id}>
                  {cs.label}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-1 pt-0.5 text-[10px]">
              {(
                [
                  ["embedIccProfile", "ICC 埋込"],
                  ["stripGps", "GPS 除去"],
                  ["stripDeviceSerial", "シリアル除去"],
                  ["keepCopyright", "著作権保持"],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex min-w-0 items-center gap-1 text-[var(--text-primary)]"
                >
                  <input
                    type="checkbox"
                    disabled={isEditLocked}
                    data-testid={`photo-export-preflight-${key}`}
                    checked={config[key]}
                    onChange={(e) =>
                      applyConfigUpdate({
                        ...config,
                        sampleId: "custom",
                        [key]: e.currentTarget.checked,
                      })
                    }
                  />
                  <span className="break-words">{label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Export Format / Quality / Bit Depth */}
          <div className="grid grid-cols-3 gap-1">
            <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>形式</span>
              <select
                data-testid="photo-export-preflight-format-select"
                disabled={isEditLocked}
                value={config.exportFormat}
                {...guardedButtonProps}
                onChange={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  applyConfigUpdate({
                    ...config,
                    sampleId: "custom",
                    exportFormat: e.currentTarget.value as ExportFileFormat,
                  });
                }}
                className="w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 py-1 text-[10px] text-[var(--select-fg)]"
              >
                {EXPORT_FORMATS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>品質</span>
              <input
                type="number"
                min={10}
                max={100}
                step={1}
                disabled={isEditLocked}
                data-testid="photo-export-preflight-qualityPct"
                value={drafts.qualityPct}
                onChange={(e) => handleCommitNumberField("qualityPct", e.currentTarget.value)}
                className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-1 font-mono text-[10px] text-[var(--text-primary)] tabular-nums"
              />
            </label>
            <label className="block min-w-0 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
              <span>深度</span>
              <select
                data-testid="photo-export-preflight-bitdepth-select"
                disabled={isEditLocked}
                value={String(config.bitDepth)}
                {...guardedButtonProps}
                onChange={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  applyConfigUpdate({
                    ...config,
                    sampleId: "custom",
                    bitDepth: Number(e.currentTarget.value) as ExportBitDepth,
                  });
                }}
                className="w-full min-w-0 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 py-1 text-[10px] text-[var(--select-fg)]"
              >
                <option value="8">8-bit</option>
                <option value="16">16-bit</option>
              </select>
            </label>
          </div>

          {/* SVG 1: 1D Step Edge USM Response Profile */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              1D エッジ応答＆ハロ安全帯
            </div>
            <svg
              data-testid="photo-export-preflight-edge-svg"
              viewBox={`0 0 ${edgeW} ${edgeH}`}
              className="block h-auto w-full"
              role="img"
              aria-label="1D ステップエッジに対する出力シャープニング応答プロファイル"
            >
              <rect
                x={edgePadL}
                y={edgePadT}
                width={edgePlotW}
                height={edgePlotH}
                fill="var(--bg-surface)"
                stroke="var(--border-subtle)"
              />
              <rect
                x={edgePadL}
                y={mapEdgeY(Math.min(1, 0.75 + haloBandHalf))}
                width={edgePlotW}
                height={Math.max(
                  2,
                  mapEdgeY(Math.max(0, 0.25 - haloBandHalf)) -
                    mapEdgeY(Math.min(1, 0.75 + haloBandHalf)),
                )}
                fill="var(--toast-success-bg)"
              />
              <polyline
                points={inPolyline}
                fill="none"
                stroke="var(--text-muted)"
                strokeWidth="1.2"
                strokeDasharray="3,2"
              />
              <polyline
                points={outPolyline}
                fill="none"
                stroke={
                  evaluation.status === "pass"
                    ? "var(--status-ok)"
                    : evaluation.status === "warn"
                      ? "var(--status-warn)"
                      : "var(--status-danger)"
                }
                strokeWidth="2"
              />
              <text x="4" y={mapEdgeY(1) + 4} fill="var(--text-muted)" fontSize="10">
                1.0
              </text>
              <text x="4" y={mapEdgeY(0.5) + 4} fill="var(--text-muted)" fontSize="10">
                0.5
              </text>
              <text x="4" y={mapEdgeY(0) + 2} fill="var(--text-muted)" fontSize="10">
                0.0
              </text>
            </svg>
          </div>

          {/* SVG 2: 4-Format Size Comparison & Gamut Coverage */}
          <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
            <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
              4 形式予想容量比較（PNG は圧縮擬似評価）
            </div>
            <svg
              data-testid="photo-export-preflight-format-svg"
              viewBox="0 0 280 116"
              className="block h-auto w-full"
              role="img"
              aria-label="PNG JPEG WebP AVIF の予想容量比較と色域カバー率"
            >
              {evaluation.formatEstimates.map((est, idx) => {
                const y = 8 + idx * 21;
                const barW = Math.max(4, (est.estimatedKiB / maxEstKiB) * 140);
                const valText =
                  est.estimatedKiB >= 1024
                    ? `${(est.estimatedKiB / 1024).toFixed(2)} MiB`
                    : `${est.estimatedKiB.toFixed(1)} KiB`;
                return (
                  <g key={est.format}>
                    <text
                      x="4"
                      y={y + 11}
                      fill={est.selected ? "var(--text-primary)" : "var(--text-secondary)"}
                      fontSize="10"
                    >
                      {est.label}
                    </text>
                    <rect
                      x="44"
                      y={y + 1}
                      width="140"
                      height="13"
                      fill="var(--bg-surface)"
                      stroke="var(--border-subtle)"
                    />
                    <rect
                      x="44"
                      y={y + 1}
                      width={barW}
                      height="13"
                      fill={
                        est.format === "avif"
                          ? "var(--status-ok)"
                          : est.format === "webp"
                            ? "var(--accent-focus)"
                            : est.format === "jpeg"
                              ? "var(--status-warn)"
                              : "var(--text-muted)"
                      }
                      stroke={est.selected ? "var(--text-primary)" : "none"}
                      strokeWidth={est.selected ? "1.5" : "0"}
                    />
                    <text x="190" y={y + 11} fill="var(--text-primary)" fontSize="10">
                      {valText}
                    </text>
                  </g>
                );
              })}
              <text x="4" y="108" fill="var(--text-muted)" fontSize="10">
                色域 {evaluation.gamutCoveragePct.toFixed(1)}% /{" "}
                {evaluation.selectedFormatEstimate.reductionPct >= 0
                  ? `削減 ${evaluation.selectedFormatEstimate.reductionPct.toFixed(1)}%`
                  : `増加 ${Math.abs(evaluation.selectedFormatEstimate.reductionPct).toFixed(1)}%`}
              </text>
            </svg>
          </div>

          {/* Findings List */}
          <div className="space-y-1">
            {evaluation.findings.length === 0 ? (
              <div className="flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]">
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                <span>すべての検査項目に合格しています。</span>
              </div>
            ) : (
              evaluation.findings.map((fd) => (
                <div
                  key={fd.code}
                  className={`flex items-start gap-1 rounded-[2px] border px-2 py-1 text-[10px] break-words ${
                    fd.severity === "fail"
                      ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
                      : fd.severity === "warn"
                        ? "border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span className="min-w-0 break-words">{fd.message}</span>
                </div>
              ))
            )}
          </div>

          {/* 4-Format Export Buttons */}
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["json", "JSON"],
                ["csv", "CSV"],
                ["md", "MD"],
                ["svg", "SVG"],
              ] as const
            ).map(([kind, lbl]) => (
              <button
                key={kind}
                type="button"
                data-testid={`photo-export-preflight-export-${kind}`}
                disabled={isEditLocked}
                {...guardedButtonProps}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  handleExportDownload(kind);
                }}
                className={`inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>{lbl}</span>
              </button>
            ))}
          </div>

          {/* JSON Pack Import */}
          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
            <label
              htmlFor={`${idPrefix}-import`}
              className="block text-[10px] text-[var(--text-secondary)]"
            >
              JSON パック再読み込み（最大 1 MiB）
            </label>
            <textarea
              id={`${idPrefix}-import`}
              rows={2}
              disabled={isEditLocked}
              data-testid="photo-export-preflight-import-textarea"
              value={importText}
              onChange={(e) => setImportText(e.currentTarget.value)}
              placeholder="JSON パックを貼り付け"
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 font-mono text-[10px] text-[var(--text-primary)]"
            />
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                data-testid="photo-export-preflight-import-btn"
                disabled={isEditLocked || importText.trim().length === 0}
                {...guardedButtonProps}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  handleImportPackText();
                }}
                className={`inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-semibold text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>取り込み</span>
              </button>
              <button
                type="button"
                data-testid="photo-export-preflight-file-btn"
                disabled={isEditLocked}
                {...guardedButtonProps}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  fileInputRef.current?.click();
                }}
                className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                ファイル読込
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                data-testid="photo-export-preflight-file-input"
                className="hidden"
                onChange={handleFileChange}
              />
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal (always visible when open, even if collapsed or disabled) */}
      {confirmModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${idPrefix}-modal-title`}
          data-testid="photo-export-preflight-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-3"
        >
          <div className="w-full max-w-[340px] space-y-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-3 text-[var(--text-primary)]">
            <h3 id={`${idPrefix}-modal-title`} className="text-[12px] font-semibold">
              {confirmModal.title}
            </h3>
            <p className="break-words text-[10px] text-[var(--text-secondary)]">
              {confirmModal.description}
            </p>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                data-testid="photo-export-preflight-modal-cancel"
                {...guardedButtonProps}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  setConfirmModal(null);
                }}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="photo-export-preflight-modal-confirm"
                disabled={disabled}
                {...guardedButtonProps}
                onClick={(e) => {
                  if (consumeBlockedKeyClick(e.currentTarget)) return;
                  handleConfirmAction();
                }}
                className={`rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                {confirmModal.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
