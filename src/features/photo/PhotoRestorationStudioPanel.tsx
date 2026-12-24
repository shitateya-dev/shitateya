import {
  AlertTriangle,
  Download,
  Redo2,
  RotateCcw,
  ShieldAlert,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  composeSplitPreviewRgba,
  DARK_SVG_THEME,
  DEFAULT_PHOTO_RESTORATION_RECIPE,
  detectActivePresetId,
  exportRestorationCsv,
  exportRestorationJson,
  exportRestorationMarkdown,
  exportRestorationSvg,
  LIGHT_SVG_THEME,
  PARAM_LABELS,
  PHOTO_RESTORATION_LIMITS,
  PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES,
  PHOTO_RESTORATION_PRESETS,
  PHOTO_RESTORATION_ZOOM_LEVELS,
  type PhotoRestorationImageBuffer,
  type PhotoRestorationPackPayload,
  type PhotoRestorationParamKey,
  type PhotoRestorationPresetId,
  type PhotoRestorationRecipe,
  type PhotoRestorationZoomLevel,
  processPhotoRestorationPreview,
  utf8ByteLength,
  validateAndParseRestorationPackJson,
  validateRecipeParamValue,
} from "./photoRestorationUiEngine";
import {
  photoRestorationActions,
  usePhotoRestorationProjectState,
} from "./photoRestorationUiStore";

export interface PhotoRestorationStudioPanelProps {
  projectId: string | null;
  layerId?: string | null;
  layerName?: string;
  isOpen: boolean;
  disabled?: boolean;
  sourceImageBuffer?: PhotoRestorationImageBuffer | null;
}

type ConfirmModalState =
  | { kind: "reset" }
  | { kind: "clear_quarantine" }
  | { kind: "import_apply"; payload: PhotoRestorationPackPayload };

interface PendingBlobEntry {
  url: string;
  timer: ReturnType<typeof setTimeout> | null;
}

const BLOB_REVOKE_GRACE_MS = 1000;

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const PARAM_KEYS: readonly PhotoRestorationParamKey[] = [
  "lumaStrength",
  "chromaStrength",
  "patchRadius",
  "dehaze",
  "clarity",
  "sharpenAmount",
  "sharpenRadius",
  "sharpenThreshold",
];

const PARAM_UNITS: Readonly<Record<PhotoRestorationParamKey, string>> = Object.freeze({
  lumaStrength: "%",
  chromaStrength: "%",
  patchRadius: "px",
  dehaze: "%",
  clarity: "%",
  sharpenAmount: "%",
  sharpenRadius: "px",
  sharpenThreshold: "%",
});

function formatDraftNumber(key: PhotoRestorationParamKey, value: number): string {
  const lim = PHOTO_RESTORATION_LIMITS[key];
  return lim.integer ? String(Math.round(value)) : value.toFixed(1);
}

function buildDraftMap(recipe: PhotoRestorationRecipe): Record<PhotoRestorationParamKey, string> {
  return {
    lumaStrength: formatDraftNumber("lumaStrength", recipe.lumaStrength),
    chromaStrength: formatDraftNumber("chromaStrength", recipe.chromaStrength),
    patchRadius: formatDraftNumber("patchRadius", recipe.patchRadius),
    dehaze: formatDraftNumber("dehaze", recipe.dehaze),
    clarity: formatDraftNumber("clarity", recipe.clarity),
    sharpenAmount: formatDraftNumber("sharpenAmount", recipe.sharpenAmount),
    sharpenRadius: formatDraftNumber("sharpenRadius", recipe.sharpenRadius),
    sharpenThreshold: formatDraftNumber("sharpenThreshold", recipe.sharpenThreshold),
  };
}

function formatMetricSigned(val: number): string {
  if (!Number.isFinite(val)) return "—";
  return `${val > 0 ? "+" : ""}${val.toFixed(1)}%`;
}

function isPlainActivationKey(event: ReactKeyboardEvent<HTMLElement>): boolean {
  if (isImeComposingKeyEvent(event)) return false;
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return false;
  return event.key === "Enter" || event.key === " ";
}

function resolveSvgTheme(): typeof DARK_SVG_THEME {
  try {
    if (
      typeof document !== "undefined" &&
      document.documentElement?.getAttribute?.("data-theme") === "light"
    ) {
      return LIGHT_SVG_THEME;
    }
  } catch {
    // Fallback to dark theme
  }
  return DARK_SVG_THEME;
}

export function PhotoRestorationStudioPanel({
  projectId,
  layerName,
  isOpen,
  disabled = false,
  sourceImageBuffer = null,
}: PhotoRestorationStudioPanelProps) {
  const baseId = useId();
  const snapshot = usePhotoRestorationProjectState(projectId);
  const effectiveDisabled = disabled;

  // Transient preview controls (NOT recorded in Undo/Redo history)
  const [zoom, setZoom] = useState<PhotoRestorationZoomLevel>(100);
  const [splitPct, setSplitPct] = useState<number>(50);

  // Draft input strings & per-field validation errors
  const [drafts, setDrafts] = useState<Record<PhotoRestorationParamKey, string>>(() =>
    buildDraftMap(snapshot.recipe),
  );
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<PhotoRestorationParamKey, string>>>(
    {},
  );

  // Runtime feedback (single alert vs single status contract)
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const activeReaderRef = useRef<FileReader | null>(null);
  const readTokenRef = useRef(0);
  const selfAbortedReadersRef = useRef<WeakSet<FileReader>>(new WeakSet());
  const executedConfirmsRef = useRef<WeakSet<object>>(new WeakSet());
  const pendingBlobsRef = useRef<Set<PendingBlobEntry>>(new Set());

  const cancelPendingImport = useCallback(() => {
    readTokenRef.current += 1;
    const reader = activeReaderRef.current;
    activeReaderRef.current = null;
    if (reader) {
      selfAbortedReadersRef.current.add(reader);
      try {
        reader.abort();
      } catch {
        // Ignore abort exceptions from already-finished readers
      }
    }
  }, []);

  const revokeAllPendingBlobs = useCallback(() => {
    for (const entry of Array.from(pendingBlobsRef.current)) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      pendingBlobsRef.current.delete(entry);
      try {
        URL.revokeObjectURL(entry.url);
      } catch {
        // Ignore revoke errors
      }
    }
  }, []);

  // Sync drafts whenever persisted recipe changes externally (preset, undo/redo, project switch, import)
  useEffect(() => {
    setDrafts(buildDraftMap(snapshot.recipe));
    setFieldErrors({});
  }, [snapshot.recipe]);

  // Auto-close modal, cancel in-flight FileReader, clear transient errors on scope/open/disabled changes
  const prevScopeKeyRef = useRef<string>("");
  useEffect(() => {
    const nextKey = `${projectId ?? ""}|${isOpen ? 1 : 0}|${effectiveDisabled ? 1 : 0}`;
    if (prevScopeKeyRef.current === nextKey) return;
    prevScopeKeyRef.current = nextKey;
    setConfirmModal(null);
    cancelPendingImport();
    setActionError(null);
    setStatusMessage(null);
  }, [projectId, isOpen, effectiveDisabled, cancelPendingImport]);

  // Cleanup on unmount: abort reader, clear timers & revoke tracked blob URLs
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelPendingImport();
      revokeAllPendingBlobs();
    };
  }, [cancelPendingImport, revokeAllPendingBlobs]);

  // Register LIFO modal Escape handler ONLY while confirm modal is actively shown
  useEffect(() => {
    if (!confirmModal || !isOpen || effectiveDisabled) {
      return;
    }
    return registerModalEscapeHandler(() => {
      setConfirmModal(null);
    });
  }, [confirmModal, isOpen, effectiveDisabled]);

  const previewResult = useMemo(() => {
    try {
      return {
        ok: true as const,
        value: processPhotoRestorationPreview(snapshot.recipe, sourceImageBuffer),
      };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : "プレビュー画像の生成に失敗しました。",
      };
    }
  }, [snapshot.recipe, sourceImageBuffer]);

  // Draw split-wipe preview onto canvas when canvas 2D context is available.
  // Adjust splitPct into zoomed canvas coordinates so the divider aligns visually at 100/200/400%.
  useEffect(() => {
    if (!previewResult.ok) return;
    const canvas = canvasRef.current;
    if (!canvas || typeof canvas.getContext !== "function") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { before, after } = previewResult.value;
    const effectiveSplitPct = Math.max(0, Math.min(100, 50 + ((splitPct - 50) * 100) / zoom));
    const composed = composeSplitPreviewRgba(before, after, effectiveSplitPct);
    canvas.width = composed.width;
    canvas.height = composed.height;
    if (typeof ctx.createImageData === "function" && typeof ctx.putImageData === "function") {
      const imgData = ctx.createImageData(composed.width, composed.height);
      imgData.data.set(composed.data);
      ctx.putImageData(imgData, 0, 0);
    }
  }, [previewResult, splitPct, zoom]);

  const activePresetId = useMemo(() => detectActivePresetId(snapshot.recipe), [snapshot.recipe]);

  const firstFieldError = useMemo(() => {
    for (const k of PARAM_KEYS) {
      const msg = fieldErrors[k];
      if (msg) return msg;
    }
    return null;
  }, [fieldErrors]);

  const previewError = previewResult.ok ? null : previewResult.error;
  // Single role="alert" contract: prioritize actionable error, then field error, then quarantine, then preview error
  const activeAlertText =
    actionError ??
    firstFieldError ??
    snapshot.alertMessage ??
    (snapshot.quarantined ? "保存データが隔離中のため変更を保護しています。" : null) ??
    previewError ??
    null;

  const setErrorFeedback = (msg: string) => {
    setStatusMessage(null);
    setActionError(msg);
  };

  const setSuccessFeedback = (msg: string) => {
    setActionError(null);
    setStatusMessage(msg);
  };

  const commitRecipe = (
    nextRecipe: PhotoRestorationRecipe,
    nextLabel?: string,
    okMsg?: string,
    clearStatus = false,
  ): boolean => {
    if (effectiveDisabled) return false;
    const res = photoRestorationActions.commitMutation(projectId, nextRecipe, nextLabel);
    if (!res.ok) {
      setErrorFeedback(res.error ?? "設定の保存に失敗しました。");
      return false;
    }
    setActionError(null);
    if (okMsg) {
      setStatusMessage(okMsg);
    } else if (clearStatus) {
      setStatusMessage(null);
    }
    return true;
  };

  const handleSliderChange = (key: PhotoRestorationParamKey, rawValue: string) => {
    if (effectiveDisabled) return;
    const checked = validateRecipeParamValue(key, rawValue);
    if (!checked.ok) {
      setErrorFeedback(checked.error);
      return;
    }
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const ok = commitRecipe(
      { ...snapshot.recipe, [key]: checked.value },
      undefined,
      undefined,
      true,
    );
    setDrafts((prev) => ({
      ...prev,
      [key]: formatDraftNumber(key, ok ? checked.value : snapshot.recipe[key]),
    }));
  };

  const handleNumberDraftChange = (key: PhotoRestorationParamKey, rawValue: string) => {
    if (effectiveDisabled) return;
    setDrafts((prev) => ({ ...prev, [key]: rawValue }));
    const checked = validateRecipeParamValue(key, rawValue);
    if (!checked.ok) {
      setStatusMessage(null);
      setFieldErrors((prev) => ({ ...prev, [key]: checked.error }));
      return;
    }
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    commitRecipe({ ...snapshot.recipe, [key]: checked.value }, undefined, undefined, true);
  };

  const handleApplyPreset = (presetId: PhotoRestorationPresetId) => {
    if (effectiveDisabled) return;
    const preset = PHOTO_RESTORATION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    commitRecipe(preset.recipe, preset.label, `プリセット「${preset.label}」を適用しました。`);
  };

  const handleUndo = () => {
    if (effectiveDisabled) return;
    const res = photoRestorationActions.undo(projectId);
    if (!res.ok) {
      setErrorFeedback(res.error ?? "Undo に失敗しました。");
      return;
    }
    if (res.changed) {
      setSuccessFeedback("直前の調整状態に戻しました。");
    }
  };

  const handleRedo = () => {
    if (effectiveDisabled) return;
    const res = photoRestorationActions.redo(projectId);
    if (!res.ok) {
      setErrorFeedback(res.error ?? "Redo に失敗しました。");
      return;
    }
    if (res.changed) {
      setSuccessFeedback("調整状態をやり直しました。");
    }
  };

  const triggerBlobDownload = (
    content: string,
    mimeType: string,
    filename: string,
    okMsg: string,
  ) => {
    if (effectiveDisabled) return;
    let url: string | null = null;
    let entry: PendingBlobEntry | null = null;
    try {
      const blob = new Blob([content], { type: mimeType });
      url = URL.createObjectURL(blob);
      entry = { url, timer: null };
      pendingBlobsRef.current.add(entry);

      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.click();

      const capturedEntry = entry;
      capturedEntry.timer = setTimeout(() => {
        pendingBlobsRef.current.delete(capturedEntry);
        capturedEntry.timer = null;
        try {
          URL.revokeObjectURL(capturedEntry.url);
        } catch {
          // Ignore revoke error during grace cleanup
        }
      }, BLOB_REVOKE_GRACE_MS);

      setSuccessFeedback(okMsg);
    } catch (err) {
      if (entry) {
        if (entry.timer !== null) clearTimeout(entry.timer);
        pendingBlobsRef.current.delete(entry);
      }
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore cleanup error
        }
      }
      const msg =
        err instanceof Error && err.message ? err.message : "書き出し処理に失敗しました。";
      setErrorFeedback(`書き出しに失敗しました: ${msg}`);
    }
  };

  const handleExport = (kind: "json" | "csv" | "md" | "svg") => {
    if (effectiveDisabled || !previewResult.ok) return;
    const { metrics } = previewResult.value;
    const nowIso = new Date().toISOString();
    const label = snapshot.label || layerName || "写真修復レシピ";
    if (kind === "json") {
      triggerBlobDownload(
        exportRestorationJson(snapshot.recipe, metrics, label, nowIso),
        "application/json;charset=utf-8",
        "photo-restoration-recipe.json",
        "修復レシピ（JSON）を書き出しました。",
      );
    } else if (kind === "csv") {
      triggerBlobDownload(
        exportRestorationCsv(snapshot.recipe, metrics, label, nowIso),
        "text/csv;charset=utf-8",
        "photo-restoration-metrics.csv",
        "画質指標レポート（CSV）を書き出しました。",
      );
    } else if (kind === "md") {
      triggerBlobDownload(
        exportRestorationMarkdown(snapshot.recipe, metrics, label, nowIso),
        "text/markdown;charset=utf-8",
        "photo-restoration-report.md",
        "画質指標レポート（Markdown）を書き出しました。",
      );
    } else {
      triggerBlobDownload(
        exportRestorationSvg(snapshot.recipe, metrics, label, resolveSvgTheme()),
        "image/svg+xml;charset=utf-8",
        "photo-restoration-metrics.svg",
        "画質指標チャート（SVG）を書き出しました。",
      );
    }
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (effectiveDisabled) return;
    const file = event.target.files?.[0] ?? null;
    // Allow selecting the same file again
    event.target.value = "";
    if (!file) return;

    cancelPendingImport();
    setConfirmModal(null);

    if (file.size === 0) {
      setErrorFeedback("選択された JSON ファイルが空です。");
      return;
    }
    if (file.size > PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES) {
      setErrorFeedback(
        `JSON ファイルサイズが上限（${PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES.toLocaleString("ja-JP")} バイト）を超えています。`,
      );
      return;
    }

    const token = readTokenRef.current + 1;
    readTokenRef.current = token;
    const reader = new FileReader();
    activeReaderRef.current = reader;

    reader.onload = () => {
      if (!mountedRef.current || readTokenRef.current !== token) return;
      activeReaderRef.current = null;
      const text = typeof reader.result === "string" ? reader.result : "";
      if (text.trim().length === 0) {
        setErrorFeedback("JSON ファイルの内容が空です。");
        return;
      }
      if (utf8ByteLength(text) > PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES) {
        setErrorFeedback(
          `JSON の UTF-8 バイト長が上限（${PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES.toLocaleString("ja-JP")} バイト）を超えています。`,
        );
        return;
      }
      const parsed = validateAndParseRestorationPackJson(text);
      if (!parsed.ok) {
        setErrorFeedback(parsed.error);
        return;
      }
      setActionError(null);
      setStatusMessage(null);
      setConfirmModal({ kind: "import_apply", payload: parsed.payload });
    };

    reader.onerror = () => {
      if (!mountedRef.current || readTokenRef.current !== token) return;
      activeReaderRef.current = null;
      const errMsg = reader.error?.message?.trim();
      setErrorFeedback(
        errMsg && errMsg.length > 0
          ? `読込エラー: ${errMsg}`
          : "JSON ファイルの読み込みに失敗しました。",
      );
    };

    reader.onabort = () => {
      if (selfAbortedReadersRef.current.has(reader)) {
        return;
      }
      if (!mountedRef.current || readTokenRef.current !== token) return;
      activeReaderRef.current = null;
      setErrorFeedback("JSON ファイルの読み込みが中断されました。");
    };

    try {
      reader.readAsText(file, "utf-8");
    } catch {
      if (readTokenRef.current === token) {
        activeReaderRef.current = null;
      }
      setErrorFeedback("JSON ファイルの読み込み開始に失敗しました。");
    }
  };

  const handleConfirmModalExecute = () => {
    if (!confirmModal || effectiveDisabled) return;
    if (executedConfirmsRef.current.has(confirmModal)) return;
    executedConfirmsRef.current.add(confirmModal);

    const pending = confirmModal;
    setConfirmModal(null);

    if (pending.kind === "reset") {
      commitRecipe(
        DEFAULT_PHOTO_RESTORATION_RECIPE,
        "写真修復レシピ",
        "調整内容を初期状態へ戻しました。",
      );
    } else if (pending.kind === "clear_quarantine") {
      const res = photoRestorationActions.clearQuarantineAndReset(projectId);
      if (!res.ok) {
        setErrorFeedback(res.error ?? "隔離解除に失敗しました。");
        return;
      }
      setSuccessFeedback("隔離を解除し、通常保存へ復帰しました。");
    } else if (pending.kind === "import_apply") {
      commitRecipe(
        pending.payload.recipe,
        pending.payload.label,
        `レシピ「${pending.payload.label}」を読み込みました。`,
      );
    }
  };

  const handleButtonKeyDown =
    (action: () => void) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (!isPlainActivationKey(e)) return;
      e.preventDefault();
      action();
    };

  const metrics = previewResult.ok ? previewResult.value.metrics : null;
  const usedFallback = previewResult.ok ? previewResult.value.usedFallbackTestImage : true;

  return (
    <div
      data-testid="photo-restoration-studio-panel"
      className="space-y-2.5 bg-[var(--bg-panel)] p-2.5 text-[var(--text-primary)]"
    >
      {/* Top status & Undo/Redo bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            data-testid="photo-restoration-active-preset"
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]"
          >
            {activePresetId === "custom"
              ? "カスタム"
              : (PHOTO_RESTORATION_PRESETS.find((p) => p.id === activePresetId)?.label ??
                "カスタム")}
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">
            {usedFallback ? "比較パターン" : "実画像入力"}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="photo-restoration-undo-btn"
            disabled={effectiveDisabled || !snapshot.canUndo}
            onClick={handleUndo}
            onKeyDown={handleButtonKeyDown(handleUndo)}
            aria-label="元に戻す"
            className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="photo-restoration-redo-btn"
            disabled={effectiveDisabled || !snapshot.canRedo}
            onClick={handleRedo}
            onKeyDown={handleButtonKeyDown(handleRedo)}
            aria-label="やり直す"
            className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            <span>進む</span>
          </button>
          <span
            data-testid="photo-restoration-history-count"
            className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
          >
            {snapshot.undoCount}/50
          </span>
        </div>
      </div>

      {/* Single role="alert" OR single role="status" (never simultaneous, never empty) */}
      {activeAlertText ? (
        <div
          role="alert"
          data-testid="photo-restoration-alert"
          className="flex items-start gap-1.5 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1.5 text-[10px] leading-relaxed text-[var(--btn-danger-fg)]"
        >
          {snapshot.quarantined ? (
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <p className="break-words">{activeAlertText}</p>
            {snapshot.quarantined && (
              <button
                type="button"
                data-testid="photo-restoration-clear-quarantine-btn"
                disabled={effectiveDisabled}
                onClick={() => setConfirmModal({ kind: "clear_quarantine" })}
                className={`rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--btn-danger-fg)] enabled:hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                隔離を解除して初期化
              </button>
            )}
          </div>
        </div>
      ) : statusMessage ? (
        <div
          role="status"
          data-testid="photo-restoration-status"
          className="rounded-[3px] border border-[var(--border-default)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--status-ok)]"
        >
          {statusMessage}
        </div>
      ) : null}

      {/* Loupe Zoom + Before/After Split Wipe Preview */}
      <div className="space-y-1.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
            拡大ルーペ前後分割比較
          </span>
          <fieldset
            className="m-0 flex items-center gap-1 border-0 p-0"
            aria-label="拡大ルーペ倍率"
          >
            {PHOTO_RESTORATION_ZOOM_LEVELS.map((level) => {
              const active = zoom === level;
              return (
                <button
                  key={level}
                  type="button"
                  data-testid={`photo-restoration-zoom-${level}`}
                  aria-pressed={active}
                  disabled={effectiveDisabled}
                  onClick={() => setZoom(level)}
                  className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  {level}%
                </button>
              );
            })}
          </fieldset>
        </div>

        <div
          data-testid="photo-restoration-preview-viewport"
          data-zoom={zoom}
          data-split={splitPct}
          className="relative h-[120px] w-full overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
        >
          <canvas
            ref={canvasRef}
            data-testid="photo-restoration-preview-canvas"
            aria-label="処理前後分割比較プレビュー"
            className="block h-full w-full"
            style={{
              transform: `scale(${zoom / 100})`,
              transformOrigin: "center center",
              imageRendering: zoom >= 200 ? "pixelated" : "auto",
            }}
          />
          <div
            aria-hidden="true"
            data-testid="photo-restoration-split-line"
            className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[var(--accent-focus)]"
            style={{ left: `${splitPct}%` }}
          />
          <span className="pointer-events-none absolute top-1 left-1 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] text-[var(--canvas-hud-fg)]">
            処理後
          </span>
          <span className="pointer-events-none absolute top-1 right-1 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 py-0.5 text-[10px] text-[var(--canvas-hud-fg)]">
            処理前
          </span>
        </div>

        <div className="flex items-center gap-2">
          <label
            htmlFor={`${baseId}-split`}
            className="shrink-0 text-[10px] text-[var(--text-secondary)]"
          >
            分割ワイプ
          </label>
          <input
            id={`${baseId}-split`}
            type="range"
            data-testid="photo-restoration-split-range"
            aria-label="処理前後分割ワイプ"
            min={0}
            max={100}
            step={1}
            value={splitPct}
            disabled={effectiveDisabled}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) {
                setSplitPct(Math.max(0, Math.min(100, Math.round(v))));
              }
            }}
            className="st-range min-w-0 flex-1"
          />
          <span
            data-testid="photo-restoration-split-value"
            className="w-[38px] shrink-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums"
          >
            {splitPct}%
          </span>
        </div>
      </div>

      {/* 6 Scene Presets */}
      <div className="space-y-1">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
          撮影シーンプリセット
        </div>
        <div className="grid grid-cols-2 gap-1">
          {PHOTO_RESTORATION_PRESETS.map((preset) => {
            const active = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`photo-restoration-preset-${preset.id}`}
                aria-pressed={active}
                disabled={effectiveDisabled}
                title={preset.description}
                onClick={() => handleApplyPreset(preset.id)}
                className={`rounded-[3px] border px-1.5 py-1 text-left text-[10px] leading-tight break-words ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 8 Adjustment Controls (slider + numeric input) */}
      <div className="space-y-2 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        {PARAM_KEYS.map((key) => {
          const lim = PHOTO_RESTORATION_LIMITS[key];
          const val = snapshot.recipe[key];
          const err = fieldErrors[key];
          const sliderId = `${baseId}-range-${key}`;
          const numId = `${baseId}-num-${key}`;
          return (
            <div key={key} className="space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={numId}
                  className="min-w-0 flex-1 text-[10px] text-[var(--text-secondary)] break-words"
                >
                  {PARAM_LABELS[key]}
                </label>
                <div className="flex shrink-0 items-center gap-1">
                  <input
                    id={numId}
                    type="text"
                    inputMode={lim.integer ? "numeric" : "decimal"}
                    data-testid={`photo-restoration-num-${key}`}
                    aria-label={`${PARAM_LABELS[key]}数値`}
                    aria-invalid={err ? "true" : undefined}
                    value={drafts[key]}
                    disabled={effectiveDisabled}
                    onChange={(e) => handleNumberDraftChange(key, e.target.value)}
                    className={`w-[54px] rounded-[2px] border px-1 py-0.5 text-right font-mono text-[10px] tabular-nums focus:outline-none ${
                      err
                        ? "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] focus:border-[var(--accent-focus)]"
                    } ${DISABLED_BTN_CLASS}`}
                  />
                  <span className="w-[16px] text-[10px] text-[var(--text-muted)]">
                    {PARAM_UNITS[key]}
                  </span>
                </div>
              </div>
              <input
                id={sliderId}
                type="range"
                data-testid={`photo-restoration-range-${key}`}
                aria-label={PARAM_LABELS[key]}
                min={lim.min}
                max={lim.max}
                step={lim.step}
                value={val}
                disabled={effectiveDisabled}
                onChange={(e) => handleSliderChange(key, e.target.value)}
                className="st-range w-full"
              />
            </div>
          );
        })}
      </div>

      {/* Live Before/After Image Quality Metrics */}
      {metrics && (
        <div className="space-y-1">
          <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
            前後画質指標（実バッファ計測）
          </div>
          <div
            data-testid="photo-restoration-metrics-grid"
            className="grid grid-cols-2 gap-1 text-[10px]"
          >
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">輝度ノイズ低減</div>
              <div
                data-testid="metric-luma-nr"
                className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetricSigned(metrics.lumaNoiseReductionPct)}
              </div>
            </div>
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">色差ノイズ低減</div>
              <div
                data-testid="metric-chroma-nr"
                className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetricSigned(metrics.chromaNoiseReductionPct)}
              </div>
            </div>
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">エッジ鮮鋭度変化</div>
              <div
                data-testid="metric-edge-sharpness"
                className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetricSigned(metrics.edgeSharpnessDeltaPct)}
              </div>
            </div>
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">平坦部ノイズ変化</div>
              <div
                data-testid="metric-flat-noise"
                className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetricSigned(metrics.flatNoiseDeltaPct)}
              </div>
            </div>
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">コントラスト回復</div>
              <div
                data-testid="metric-contrast-recovery"
                className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {formatMetricSigned(metrics.contrastRecoveryPct)}
              </div>
            </div>
            <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
              <div className="text-[var(--text-muted)]">平均色差</div>
              <div
                data-testid="metric-color-delta"
                className="font-mono font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {Number.isFinite(metrics.meanColorDelta)
                  ? `${metrics.meanColorDelta.toFixed(2)}%`
                  : "—"}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Export / Import / Reset Controls */}
      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            data-testid="photo-restoration-export-json"
            disabled={effectiveDisabled || !previewResult.ok}
            onClick={() => handleExport("json")}
            className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Download className="h-3 w-3 shrink-0" />
            <span>JSON</span>
          </button>
          <button
            type="button"
            data-testid="photo-restoration-export-csv"
            disabled={effectiveDisabled || !previewResult.ok}
            onClick={() => handleExport("csv")}
            className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Download className="h-3 w-3 shrink-0" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            data-testid="photo-restoration-export-md"
            disabled={effectiveDisabled || !previewResult.ok}
            onClick={() => handleExport("md")}
            className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Download className="h-3 w-3 shrink-0" />
            <span>MD</span>
          </button>
          <button
            type="button"
            data-testid="photo-restoration-export-svg"
            disabled={effectiveDisabled || !previewResult.ok}
            onClick={() => handleExport("svg")}
            className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Download className="h-3 w-3 shrink-0" />
            <span>SVG</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <input
            ref={fileInputRef}
            id={`${baseId}-import-file`}
            type="file"
            accept=".json,application/json"
            data-testid="photo-restoration-import-input"
            aria-label="修復レシピJSONを読み込む"
            disabled={effectiveDisabled}
            onChange={handleImportFileChange}
            className="hidden"
          />
          <button
            type="button"
            data-testid="photo-restoration-import-btn"
            disabled={effectiveDisabled}
            onClick={() => fileInputRef.current?.click()}
            className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Upload className="h-3 w-3 shrink-0" />
            <span>JSON 読込</span>
          </button>
          <button
            type="button"
            data-testid="photo-restoration-reset-btn"
            disabled={effectiveDisabled || snapshot.quarantined}
            onClick={() => setConfirmModal({ kind: "reset" })}
            className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-primary)] enabled:hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <RotateCcw className="h-3 w-3 shrink-0" />
            <span>初期化</span>
          </button>
        </div>
      </div>

      {/* Confirm Modal (LIFO Escape handler registered strictly while open) */}
      {confirmModal && isOpen && !effectiveDisabled && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="photo-restoration-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--canvas-hud-bg)] p-4"
        >
          <div className="w-full max-w-[340px] space-y-3 rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-popover)] p-4 text-[var(--text-primary)]">
            <h3 className="text-[12px] font-semibold text-[var(--text-primary)]">
              {confirmModal.kind === "reset"
                ? "調整内容を初期化しますか？"
                : confirmModal.kind === "clear_quarantine"
                  ? "隔離を解除して初期化しますか？"
                  : "読み込んだレシピを適用しますか？"}
            </h3>
            <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {confirmModal.kind === "reset"
                ? "すべての調整パラメータをゼロ（無劣化状態）へ戻します。"
                : confirmModal.kind === "clear_quarantine"
                  ? "破損していた保存データを破棄し、この作品の通常保存を再開します。"
                  : `「${confirmModal.payload.label}」の設定で現在のレシピを上書きします。`}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                data-testid="photo-restoration-confirm-cancel"
                onClick={() => setConfirmModal(null)}
                className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="photo-restoration-confirm-ok"
                onClick={handleConfirmModalExecute}
                className="rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)]"
              >
                適用する
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
