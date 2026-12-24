import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Redo2,
  RotateCcw,
  Sparkles,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  ALLOWED_LUT_SIZES,
  applyColorTransferToRgbaBuffer,
  buildRgbSliceVectors,
  COLOR_TRANSFER_REFERENCES,
  type ColorTransferConfig,
  type ColorTransferJsonPack,
  type ColorTransferLutSize,
  type ColorTransferMethod,
  compileColorTransferTransform,
  compositeSplitWipePreview,
  computeFrameDeltaEMetrics,
  computeLabStatsFromRgba,
  distillColorTransferLut,
  exportRgbSliceSvgMarkup,
  exportTransferPackToJson,
  exportTransferReportToCsv,
  exportTransferReportToMarkdown,
  getReferencePresetById,
  isValidRgbaImageLike,
  parseStrictTransferJsonPack,
  type RgbaImageLike,
  SINGLE_PACK_MAX_UTF8_BYTES,
  sanitizeLutTitleForDisplay,
  serializeColorTransferCube,
} from "./colorTransferLutEngine";
import {
  colorTransferActions,
  normalizeNamespaceKey,
  useColorTransferBucket,
} from "./colorTransferLutStore";
import { buildStudioLutTestPlate, type ParsedLut } from "./lutCubeEngine";

export interface ColorTransferLutPanelProps {
  readonly projectId?: string;
  readonly scopeKey?: string;
  readonly sourceImage?: RgbaImageLike | null;
  readonly disabled?: boolean;
  readonly onImportLut?: (lut: ParsedLut) => void;
  readonly onLutApplied?: (lut: ParsedLut) => void;
  readonly initialOpen?: boolean;
  readonly theme?: "dark" | "light";
}

interface ConfirmAction {
  readonly id: number;
  readonly pack: ColorTransferJsonPack;
  readonly label: string;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function isButtonActivationBlocked(e: KeyboardEvent<HTMLElement>): boolean {
  if (e.key !== "Enter" && e.key !== " ") return false;
  return Boolean(isImeComposingKeyEvent(e) || e.repeat || e.altKey || e.ctrlKey || e.metaKey);
}

function safeDownloadFilename(stem: string, ext: string): string {
  const clean = Array.from(stem.trim(), (ch) => (ch.charCodeAt(0) < 32 ? "_" : ch))
    .join("")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 64);
  return `${clean || "color-transfer-lut"}.${ext}`;
}

export function ColorTransferLutPanel({
  projectId,
  scopeKey,
  sourceImage = null,
  disabled = false,
  onImportLut,
  onLutApplied,
  initialOpen = false,
  theme,
}: ColorTransferLutPanelProps) {
  const bucket = useColorTransferBucket(projectId, scopeKey);
  const nsKey = normalizeNamespaceKey(projectId, scopeKey);

  const [open, setOpen] = useState(initialOpen);
  const [titleDraft, setTitleDraft] = useState(bucket.config.customTitle);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [localAlert, setLocalAlert] = useState<string | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const nsKeyRef = useRef(nsKey);
  nsKeyRef.current = nsKey;
  const prevNsKeyRef = useRef(nsKey);
  const titleFocusedRef = useRef(false);
  const titleFocusNsKeyRef = useRef<string | null>(null);
  const skipTitleBlurRef = useRef(false);

  const readTokenRef = useRef(0);
  const activeReaderRef = useRef<{ reader: FileReader; markSelfAbort: () => void } | null>(null);
  const activeBlobUrlsRef = useRef<Set<string>>(new Set());
  const executedConfirmActionsRef = useRef<WeakSet<ConfirmAction>>(new WeakSet());
  const nextConfirmIdRef = useRef(1);

  const abortActiveReader = useCallback(() => {
    readTokenRef.current += 1;
    const current = activeReaderRef.current;
    activeReaderRef.current = null;
    if (current) {
      current.markSelfAbort();
      try {
        current.reader.abort();
      } catch {
        // Ignore abort errors on mock/restricted FileReader instances
      }
    }
  }, []);

  const revokeAllBlobUrls = useCallback(() => {
    for (const url of activeBlobUrlsRef.current) {
      try {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      } catch {
        // Ignore revoke errors
      }
    }
    activeBlobUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    colorTransferActions.ensureHydrated();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortActiveReader();
      revokeAllBlobUrls();
    };
  }, [abortActiveReader, revokeAllBlobUrls]);

  // PR #1276 scope switch isolation: never leak drafts, confirm modal, active FileReader, or notices across clips
  useEffect(() => {
    if (prevNsKeyRef.current === nsKey) return;
    prevNsKeyRef.current = nsKey;
    abortActiveReader();
    setReadingFile(false);
    setConfirmAction(null);
    setLocalAlert(null);
    setLocalNotice(null);
    setTitleError(null);
    skipTitleBlurRef.current = true;
    titleFocusedRef.current = false;
    titleFocusNsKeyRef.current = null;
    setTitleDraft(bucket.config.customTitle);
  }, [nsKey, abortActiveReader, bucket.config.customTitle]);

  // Sync draft when bucket updates externally (undo/redo/json import), without clobbering active typing
  useEffect(() => {
    if (titleFocusedRef.current) return;
    setTitleDraft(bucket.config.customTitle);
    setTitleError(null);
  }, [bucket.config.customTitle]);

  // Abort reads & close modal if disabled or collapsed
  useEffect(() => {
    if (!disabled && open) return;
    abortActiveReader();
    setReadingFile(false);
    setConfirmAction(null);
    if (disabled) {
      titleFocusedRef.current = false;
      skipTitleBlurRef.current = true;
    }
  }, [disabled, open, abortActiveReader]);

  // LIFO Escape handler registered strictly while confirmation modal is visible
  useEffect(() => {
    if (!confirmAction || !open || disabled) return;
    return registerModalEscapeHandler(() => {
      setConfirmAction(null);
    });
  }, [confirmAction, open, disabled]);

  const fallbackPlate = useMemo(() => buildStudioLutTestPlate(192, 84), []);
  const activePlate = isValidRgbaImageLike(sourceImage) ? sourceImage : fallbackPlate;

  const sourceStats = useMemo(() => {
    return (
      computeLabStatsFromRgba(activePlate, 4) ?? {
        mean: [48, 0, 0] as const,
        covariance: [
          [220, 0, 0],
          [0, 120, 0],
          [0, 0, 120],
        ] as const,
        sampleCount: 1,
      }
    );
  }, [activePlate]);

  const activePreset = useMemo(
    () => getReferencePresetById(bucket.config.referenceId),
    [bucket.config.referenceId],
  );

  const targetStats = bucket.customReferenceStats ?? activePreset.stats;

  const compiledTransform = useMemo(
    () => compileColorTransferTransform(sourceStats, targetStats, bucket.config),
    [sourceStats, targetStats, bucket.config],
  );

  const deltaEMetrics = useMemo(
    () => computeFrameDeltaEMetrics(activePlate, targetStats, compiledTransform, 4),
    [activePlate, targetStats, compiledTransform],
  );

  const sliceVectors = useMemo(
    () => buildRgbSliceVectors(compiledTransform, 0.5, 5),
    [compiledTransform],
  );

  // Render live Before/After split-wipe canvas when expanded
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    try {
      const { width, height, data } = activePlate;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const after = applyColorTransferToRgbaBuffer(activePlate, compiledTransform);
      const composited = compositeSplitWipePreview(
        data,
        after,
        width,
        height,
        bucket.config.wipePosition,
      );
      const imgData = ctx.createImageData(width, height);
      imgData.data.set(composited);
      ctx.putImageData(imgData, 0, 0);
    } catch {
      // Safely ignore restricted canvas context errors
    }
  }, [open, activePlate, compiledTransform, bucket.config.wipePosition]);

  const updateConfig = useCallback(
    (patch: Partial<ColorTransferConfig>, customStats?: typeof bucket.customReferenceStats) => {
      if (disabled) return;
      const res = colorTransferActions.commitConfig(projectId, scopeKey, patch, customStats);
      if (!res.ok) {
        setLocalNotice(null);
        setLocalAlert(res.message);
      } else {
        setLocalAlert(null);
      }
    },
    [disabled, projectId, scopeKey],
  );

  const handleTitleChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    titleFocusedRef.current = true;
    titleFocusNsKeyRef.current = nsKeyRef.current;
    skipTitleBlurRef.current = false;
    const nextRaw = e.currentTarget.value;
    setTitleDraft(nextRaw);
    const check = sanitizeLutTitleForDisplay(nextRaw);
    if (!check.ok) {
      setTitleError(check.error);
      return;
    }
    setTitleError(null);
  };

  const handleTitleCommit = () => {
    if (disabled) return;
    if (skipTitleBlurRef.current) {
      skipTitleBlurRef.current = false;
      return;
    }
    const check = sanitizeLutTitleForDisplay(titleDraft);
    if (!check.ok) {
      setTitleError(check.error);
      return;
    }
    setTitleError(null);
    updateConfig({ customTitle: check.sanitized });
  };

  const triggerBlobDownload = useCallback(
    (content: string, mimeType: string, filename: string, successMessage: string) => {
      if (disabled) return;
      if (
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function" ||
        typeof URL.revokeObjectURL !== "function" ||
        typeof document === "undefined"
      ) {
        setLocalNotice(null);
        setLocalAlert("この環境ではファイル書き出しを利用できません。");
        return;
      }

      let url: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      try {
        const blob = new Blob([content], { type: mimeType });
        url = URL.createObjectURL(blob);
        activeBlobUrlsRef.current.add(url);
        anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        setLocalAlert(null);
        setLocalNotice(successMessage);
      } catch {
        setLocalNotice(null);
        setLocalAlert("ファイルの書き出し中にエラーが発生しました。");
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore removeChild error
          }
        }
        if (url !== null) {
          activeBlobUrlsRef.current.delete(url);
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore revoke error
          }
        }
      }
    },
    [disabled],
  );

  const handleExportCube = () => {
    if (disabled) return;
    const lut = distillColorTransferLut(sourceStats, targetStats, bucket.config);
    const cubeText = serializeColorTransferCube(lut, bucket.config.customTitle);
    const filename = safeDownloadFilename(lut.title, "cube");
    triggerBlobDownload(
      cubeText,
      "text/plain;charset=utf-8",
      filename,
      `.cube（${lut.size}³）を書き出しました`,
    );
  };

  const handleApplyToBrowser = () => {
    if (disabled || !onImportLut) return;
    const lut = distillColorTransferLut(sourceStats, targetStats, bucket.config);
    onImportLut(lut);
    onLutApplied?.(lut);
    setLocalAlert(null);
    setLocalNotice(`「${lut.title}」（${lut.size}³）を LUT 一覧へ追加しました`);
  };

  const handleExportJson = () => {
    if (disabled) return;
    const json = exportTransferPackToJson({
      config: bucket.config,
      customReferenceStats: bucket.customReferenceStats,
    });
    triggerBlobDownload(
      json,
      "application/json;charset=utf-8",
      safeDownloadFilename(bucket.config.customTitle, "json"),
      "設定 JSON を書き出しました",
    );
  };

  const handleExportCsv = () => {
    if (disabled) return;
    const csv = exportTransferReportToCsv({
      config: bucket.config,
      metrics: deltaEMetrics,
      referenceLabel: bucket.customReferenceStats ? "カスタム参照" : activePreset.label,
    });
    triggerBlobDownload(
      csv,
      "text/csv;charset=utf-8",
      safeDownloadFilename(bucket.config.customTitle, "csv"),
      "CSV レポートを書き出しました",
    );
  };

  const handleExportMarkdown = () => {
    if (disabled) return;
    const md = exportTransferReportToMarkdown({
      config: bucket.config,
      metrics: deltaEMetrics,
      referenceLabel: bucket.customReferenceStats ? "カスタム参照" : activePreset.label,
    });
    triggerBlobDownload(
      md,
      "text/markdown;charset=utf-8",
      safeDownloadFilename(bucket.config.customTitle, "md"),
      "Markdown レポートを書き出しました",
    );
  };

  const handleExportSvg = () => {
    if (disabled) return;
    const resolvedTheme: "dark" | "light" =
      theme ??
      (typeof document !== "undefined" && document.documentElement?.dataset?.theme === "light"
        ? "light"
        : "dark");
    const svg = exportRgbSliceSvgMarkup(sliceVectors, {
      title: bucket.config.customTitle,
      theme: resolvedTheme,
    });
    triggerBlobDownload(
      svg,
      "image/svg+xml;charset=utf-8",
      safeDownloadFilename(bucket.config.customTitle, "svg"),
      "RGB 格子分布 SVG を書き出しました",
    );
  };

  const handleJsonFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    const file = inputEl.files?.[0] ?? null;
    inputEl.value = "";
    if (disabled || !file) return;

    if (file.size === 0) {
      setLocalNotice(null);
      setLocalAlert("選択されたファイルが空です（0 バイト）。");
      return;
    }
    if (file.size > SINGLE_PACK_MAX_UTF8_BYTES) {
      setLocalNotice(null);
      setLocalAlert("ファイルサイズが上限（1,048,576 バイト）を超えています。");
      return;
    }

    abortActiveReader();
    const token = readTokenRef.current + 1;
    readTokenRef.current = token;
    const startedNsKey = nsKeyRef.current;

    if (typeof FileReader === "undefined") {
      setLocalNotice(null);
      setLocalAlert("この環境ではファイルを読み取れません。");
      return;
    }

    let selfAborted = false;
    let reader: FileReader;
    try {
      reader = new FileReader();
    } catch {
      setLocalNotice(null);
      setLocalAlert("ファイル読取を開始できませんでした。");
      return;
    }

    activeReaderRef.current = {
      reader,
      markSelfAbort: () => {
        selfAborted = true;
      },
    };
    setReadingFile(true);
    setLocalAlert(null);
    setLocalNotice(null);

    const isStale = () =>
      !mountedRef.current ||
      disabledRef.current ||
      token !== readTokenRef.current ||
      nsKeyRef.current !== startedNsKey;

    reader.onload = () => {
      if (isStale()) return;
      activeReaderRef.current = null;
      setReadingFile(false);

      let text = "";
      if (reader.result instanceof ArrayBuffer) {
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(reader.result);
        } catch {
          setLocalAlert("不正な UTF-8 バイト列が含まれているため読み込めません。");
          return;
        }
      } else if (typeof reader.result === "string") {
        text = reader.result;
      } else {
        setLocalAlert("ファイル内容を解釈できませんでした。");
        return;
      }

      if (text.trim().length === 0) {
        setLocalAlert("ファイル内容が空または空白のみです。");
        return;
      }

      const parsed = parseStrictTransferJsonPack(text);
      if (!parsed.ok) {
        setLocalAlert(parsed.message);
        return;
      }

      const id = nextConfirmIdRef.current;
      nextConfirmIdRef.current += 1;
      setConfirmAction({
        id,
        pack: parsed.pack,
        label: parsed.pack.config.customTitle,
      });
    };

    reader.onerror = () => {
      if (isStale()) return;
      activeReaderRef.current = null;
      setReadingFile(false);
      setLocalAlert("ファイルの読み取り中にエラーが発生しました。");
    };

    reader.onabort = () => {
      if (selfAborted) return;
      if (isStale()) return;
      activeReaderRef.current = null;
      setReadingFile(false);
      setLocalAlert("ファイルの読み取りが外部から中断されました。");
    };

    try {
      reader.readAsArrayBuffer(file);
    } catch {
      activeReaderRef.current = null;
      setReadingFile(false);
      setLocalAlert("ファイルの読み取り開始に失敗しました。");
    }
  };

  const handleConfirmImport = () => {
    if (disabled || !confirmAction) return;
    if (executedConfirmActionsRef.current.has(confirmAction)) return;
    executedConfirmActionsRef.current.add(confirmAction);

    const action = confirmAction;
    setConfirmAction(null);
    const res = colorTransferActions.commitConfig(
      projectId,
      scopeKey,
      action.pack.config,
      action.pack.customReferenceStats,
    );
    if (!res.ok) {
      setLocalNotice(null);
      setLocalAlert(res.message);
      return;
    }
    setTitleDraft(action.pack.config.customTitle);
    setTitleError(null);
    setLocalAlert(null);
    setLocalNotice(`「${action.pack.config.customTitle}」を読み込みました`);
  };

  const handleButtonKeyDown = (action: () => void) => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (isButtonActivationBlocked(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      action();
    }
  };

  // Single aggregated role="alert" inside this studio panel
  const effectiveAlert = localAlert ?? bucket.storageError ?? null;

  return (
    <div
      data-testid="ctlut-studio-root"
      className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <button
        type="button"
        data-testid="ctlut-toggle-btn"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((v) => !v);
        }}
        onKeyDown={handleButtonKeyDown(() => {
          if (disabled) return;
          setOpen((v) => !v);
        })}
        className={`flex w-full items-center justify-between gap-1 rounded-[2px] border border-transparent px-1 py-0.5 text-left text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
      >
        <span className="flex min-w-0 items-center gap-1 break-words">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          )}
          <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span>参照カラーマッチ＆LUT蒸留</span>
        </span>
        <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-mono text-[var(--text-secondary)] tabular-nums">
          {bucket.config.lutSize}³
        </span>
      </button>

      {open && (
        <div
          data-testid="ctlut-studio-panel"
          className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-2"
        >
          {/* Single aggregated role="alert" */}
          {effectiveAlert && (
            <div
              role="alert"
              data-testid="ctlut-alert"
              className="flex flex-col gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-1.5 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
            >
              <div className="flex items-start gap-1">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                <span className="min-w-0 flex-1 break-words">{effectiveAlert}</span>
              </div>
              {bucket.quarantined && (
                <button
                  type="button"
                  data-testid="ctlut-reset-quarantine-btn"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled) return;
                    const res = colorTransferActions.clearQuarantineAndReset(projectId, scopeKey);
                    if (res.ok) {
                      setLocalAlert(null);
                      setLocalNotice(res.message);
                    } else {
                      setLocalAlert(res.message);
                    }
                  }}
                  onKeyDown={handleButtonKeyDown(() => {
                    if (disabled) return;
                    const res = colorTransferActions.clearQuarantineAndReset(projectId, scopeKey);
                    if (res.ok) {
                      setLocalAlert(null);
                      setLocalNotice(res.message);
                    } else {
                      setLocalAlert(res.message);
                    }
                  })}
                  className={`self-start rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  隔離を解除して初期化
                </button>
              )}
            </div>
          )}

          {localNotice && !effectiveAlert && (
            <div
              data-testid="ctlut-notice"
              className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-1.5 py-1 text-[10px] leading-snug text-[var(--tone-emerald-fg)] break-words"
            >
              {localNotice}
            </div>
          )}

          {/* Split-wipe Before/After Preview Canvas */}
          <div className="flex flex-col gap-1">
            <div className="relative w-full overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
              <canvas
                ref={canvasRef}
                data-testid="ctlut-preview-canvas"
                aria-label="参照カラー転写 前後分割比較プレビュー"
                className="block h-[84px] w-full"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--accent-focus)]"
                style={{ left: `${bucket.config.wipePosition}%` }}
              />
              <span className="pointer-events-none absolute left-1 top-1 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 text-[10px] text-[var(--canvas-hud-fg)]">
                元
              </span>
              <span className="pointer-events-none absolute right-1 top-1 rounded-[2px] bg-[var(--canvas-hud-bg)] px-1 text-[10px] text-[var(--canvas-hud-fg)]">
                後
              </span>
            </div>

            <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
              <div className="flex items-center justify-between">
                <span>比較ワイプ</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {Math.round(bucket.config.wipePosition)}%
                </span>
              </div>
              <input
                type="range"
                data-testid="ctlut-wipe-slider"
                min={0}
                max={100}
                step={1}
                disabled={disabled}
                value={bucket.config.wipePosition}
                onChange={(e) => updateConfig({ wipePosition: Number(e.currentTarget.value) })}
                className="st-range w-full"
              />
            </label>
          </div>

          {/* Perceptual Delta-E Metrics */}
          <div
            data-testid="ctlut-delta-e-card"
            className="grid grid-cols-3 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1 text-center"
          >
            <div className="flex flex-col">
              <span className="text-[10px] text-[var(--text-muted)]">ΔE 前</span>
              <span
                data-testid="ctlut-delta-e-before"
                className="font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {deltaEMetrics.hasData ? deltaEMetrics.beforeDeltaE.toFixed(1) : "—"}
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-[10px] text-[var(--text-muted)]">ΔE 後</span>
              <span
                data-testid="ctlut-delta-e-after"
                className="font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {deltaEMetrics.hasData ? deltaEMetrics.afterDeltaE.toFixed(1) : "—"}
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-[10px] text-[var(--text-muted)]">改善</span>
              <span
                data-testid="ctlut-delta-e-improvement"
                className="font-mono text-[10px] font-semibold text-[var(--status-ok)] tabular-nums"
              >
                {deltaEMetrics.hasData
                  ? `${deltaEMetrics.improvement >= 0 ? "+" : ""}${deltaEMetrics.improvement.toFixed(1)}`
                  : "—"}
              </span>
            </div>
          </div>

          {/* 6 Reference Look Presets */}
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">参照見本</span>
            <div className="grid grid-cols-2 gap-1">
              {COLOR_TRANSFER_REFERENCES.map((preset) => {
                const selected =
                  !bucket.customReferenceStats && bucket.config.referenceId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`ctlut-ref-${preset.id}`}
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => updateConfig({ referenceId: preset.id }, null)}
                    onKeyDown={handleButtonKeyDown(() =>
                      updateConfig({ referenceId: preset.id }, null),
                    )}
                    className={`flex flex-col gap-1 rounded-[2px] border p-1 text-left ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    <div className="flex h-2.5 w-full overflow-hidden rounded-[1px] border border-[var(--border-subtle)]">
                      {preset.swatches.map((hex, i) => (
                        <span
                          key={`${preset.id}-${["shadow", "mid-low", "mid-high", "high"][i] ?? hex}`}
                          className="h-full flex-1"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                    <span className="flex items-center justify-between gap-0.5 text-[10px] font-medium leading-tight break-words">
                      <span>{preset.shortLabel}</span>
                      {selected && (
                        <Check className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Transfer Method */}
          <div className="grid grid-cols-2 gap-1">
            {(
              [
                { id: "optimal_transport", label: "共分散整合" },
                { id: "reinhard_diagonal", label: "チャネル別" },
              ] as readonly { readonly id: ColorTransferMethod; readonly label: string }[]
            ).map((m) => {
              const active = bucket.config.method === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`ctlut-method-${m.id}`}
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => updateConfig({ method: m.id })}
                  onKeyDown={handleButtonKeyDown(() => updateConfig({ method: m.id }))}
                  className={`rounded-[2px] border px-1 py-1 text-[10px] font-medium ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {/* Intensity, Max Gain, Luminance Preserve, LUT Size */}
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
              <div className="flex items-center justify-between">
                <span>適用強度</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {Math.round(bucket.config.intensity)}%
                </span>
              </div>
              <input
                type="range"
                data-testid="ctlut-intensity-slider"
                min={0}
                max={100}
                step={1}
                disabled={disabled}
                value={bucket.config.intensity}
                onChange={(e) => updateConfig({ intensity: Number(e.currentTarget.value) })}
                className="st-range w-full"
              />
            </label>

            <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
              <div className="flex items-center justify-between">
                <span>過剰ゲイン上限</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {bucket.config.maxGain.toFixed(1)}x
                </span>
              </div>
              <input
                type="range"
                data-testid="ctlut-maxgain-slider"
                min={1}
                max={4}
                step={0.1}
                disabled={disabled}
                value={bucket.config.maxGain}
                onChange={(e) => updateConfig({ maxGain: Number(e.currentTarget.value) })}
                className="st-range w-full"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-1">
              <button
                type="button"
                data-testid="ctlut-preserve-luma-btn"
                aria-pressed={bucket.config.preserveLuminance}
                disabled={disabled}
                onClick={() =>
                  updateConfig({ preserveLuminance: !bucket.config.preserveLuminance })
                }
                onKeyDown={handleButtonKeyDown(() =>
                  updateConfig({ preserveLuminance: !bucket.config.preserveLuminance }),
                )}
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                  bucket.config.preserveLuminance
                    ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                } ${DISABLED_BTN_CLASS}`}
              >
                輝度保持 {bucket.config.preserveLuminance ? "ON" : "OFF"}
              </button>

              <div className="flex items-center gap-0.5">
                {ALLOWED_LUT_SIZES.map((sz: ColorTransferLutSize) => {
                  const active = bucket.config.lutSize === sz;
                  return (
                    <button
                      key={sz}
                      type="button"
                      data-testid={`ctlut-size-${sz}`}
                      aria-pressed={active}
                      disabled={disabled}
                      onClick={() => updateConfig({ lutSize: sz })}
                      onKeyDown={handleButtonKeyDown(() => updateConfig({ lutSize: sz }))}
                      className={`rounded-[2px] border px-1 py-0.5 font-mono text-[10px] tabular-nums ${
                        active
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      {sz}³
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* RGB Lattice Slice SVG (B = 0.5) */}
          <div className="flex flex-col gap-0.5">
            <span className="text-[10px] text-[var(--text-muted)]">RGB 格子スライス（B=0.5）</span>
            <svg
              data-testid="ctlut-rgb-slice-svg"
              viewBox="0 0 160 160"
              role="img"
              aria-label="RGB 格子変換ベクトル分布"
              className="h-[110px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            >
              {sliceVectors.map((v) => (
                <g key={`${v.r.toFixed(2)}-${v.g.toFixed(2)}-${v.b.toFixed(2)}`}>
                  <line
                    x1={v.inX.toFixed(2)}
                    y1={v.inY.toFixed(2)}
                    x2={v.outX.toFixed(2)}
                    y2={v.outY.toFixed(2)}
                    stroke="var(--text-primary)"
                    strokeWidth="1.2"
                  />
                  <circle
                    cx={v.inX.toFixed(2)}
                    cy={v.inY.toFixed(2)}
                    r="3.2"
                    fill={v.inHex}
                    stroke="var(--border-default)"
                    strokeWidth="0.8"
                  />
                  <circle
                    cx={v.outX.toFixed(2)}
                    cy={v.outY.toFixed(2)}
                    r="2.1"
                    fill={v.outHex}
                    stroke="var(--accent-focus)"
                    strokeWidth="0.8"
                  />
                </g>
              ))}
            </svg>
          </div>

          {/* Custom Title Input (no maxLength=, self-corruption safe) */}
          <div className="flex flex-col gap-0.5">
            <label htmlFor="ctlut-title-input" className="text-[10px] text-[var(--text-secondary)]">
              書き出しタイトル
            </label>
            <input
              id="ctlut-title-input"
              type="text"
              data-testid="ctlut-title-input"
              aria-invalid={Boolean(titleError)}
              disabled={disabled}
              value={titleDraft}
              onFocus={() => {
                titleFocusedRef.current = true;
                titleFocusNsKeyRef.current = nsKeyRef.current;
                skipTitleBlurRef.current = false;
              }}
              onChange={handleTitleChange}
              onBlur={() => {
                const focusedScope = titleFocusNsKeyRef.current;
                titleFocusedRef.current = false;
                titleFocusNsKeyRef.current = null;
                if (focusedScope !== null && focusedScope !== nsKeyRef.current) {
                  skipTitleBlurRef.current = false;
                  return;
                }
                handleTitleCommit();
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleTitleCommit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  skipTitleBlurRef.current = true;
                  setTitleDraft(bucket.config.customTitle);
                  setTitleError(null);
                  e.currentTarget.blur();
                }
              }}
              className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${
                titleError ? "border-[var(--status-danger)]" : "border-[var(--border-default)]"
              } ${DISABLED_BTN_CLASS}`}
            />
            {titleError && (
              <span
                data-testid="ctlut-title-error"
                className="text-[10px] leading-snug text-[var(--btn-danger-fg)] break-words"
              >
                {titleError}
              </span>
            )}
          </div>

          {/* Primary Actions: Apply to LUT Browser, Export .cube, Undo/Redo */}
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="ctlut-apply-lut-btn"
              disabled={disabled || !onImportLut}
              onClick={handleApplyToBrowser}
              onKeyDown={handleButtonKeyDown(handleApplyToBrowser)}
              className={`flex items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Check className="h-3 w-3 shrink-0" />
              <span>一覧へ追加</span>
            </button>
            <button
              type="button"
              data-testid="ctlut-export-cube-btn"
              disabled={disabled}
              onClick={handleExportCube}
              onKeyDown={handleButtonKeyDown(handleExportCube)}
              className={`flex items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Download className="h-3 w-3 shrink-0" />
              <span>.cube 書出</span>
            </button>
          </div>

          {/* 4-Format Exports + JSON Import + Undo/Redo */}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="ctlut-export-json-btn"
                disabled={disabled}
                onClick={handleExportJson}
                onKeyDown={handleButtonKeyDown(handleExportJson)}
                className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileJson className="h-2.5 w-2.5" />
                <span>JSON</span>
              </button>
              <button
                type="button"
                data-testid="ctlut-export-csv-btn"
                disabled={disabled}
                onClick={handleExportCsv}
                onKeyDown={handleButtonKeyDown(handleExportCsv)}
                className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileSpreadsheet className="h-2.5 w-2.5" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                data-testid="ctlut-export-md-btn"
                disabled={disabled}
                onClick={handleExportMarkdown}
                onKeyDown={handleButtonKeyDown(handleExportMarkdown)}
                className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileText className="h-2.5 w-2.5" />
                <span>MD</span>
              </button>
              <button
                type="button"
                data-testid="ctlut-export-svg-btn"
                disabled={disabled}
                onClick={handleExportSvg}
                onKeyDown={handleButtonKeyDown(handleExportSvg)}
                className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <FileCode2 className="h-2.5 w-2.5" />
                <span>SVG</span>
              </button>
            </div>

            <div className="flex items-center gap-0.5">
              <button
                type="button"
                data-testid="ctlut-undo-btn"
                aria-label="転写設定を元に戻す"
                disabled={disabled || bucket.historyPast.length === 0}
                onClick={() => {
                  if (disabled || bucket.historyPast.length === 0) return;
                  const res = colorTransferActions.undo(projectId, scopeKey);
                  if (!res.ok) setLocalAlert(res.message);
                }}
                onKeyDown={handleButtonKeyDown(() => {
                  if (disabled || bucket.historyPast.length === 0) return;
                  const res = colorTransferActions.undo(projectId, scopeKey);
                  if (!res.ok) setLocalAlert(res.message);
                })}
                className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Undo2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                data-testid="ctlut-redo-btn"
                aria-label="転写設定をやり直す"
                disabled={disabled || bucket.historyFuture.length === 0}
                onClick={() => {
                  if (disabled || bucket.historyFuture.length === 0) return;
                  const res = colorTransferActions.redo(projectId, scopeKey);
                  if (!res.ok) setLocalAlert(res.message);
                }}
                onKeyDown={handleButtonKeyDown(() => {
                  if (disabled || bucket.historyFuture.length === 0) return;
                  const res = colorTransferActions.redo(projectId, scopeKey);
                  if (!res.ok) setLocalAlert(res.message);
                })}
                className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
              >
                <Redo2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* JSON Import + Reset */}
          <div className="flex items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
              data-testid="ctlut-json-file-input"
              accept=".json,application/json"
              disabled={disabled}
              onChange={handleJsonFileChange}
              className="sr-only"
            />
            <button
              type="button"
              data-testid="ctlut-import-json-btn"
              disabled={disabled || readingFile}
              onClick={() => {
                if (disabled || readingFile) return;
                fileInputRef.current?.click();
              }}
              onKeyDown={handleButtonKeyDown(() => {
                if (disabled || readingFile) return;
                fileInputRef.current?.click();
              })}
              className={`flex flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
            >
              <Upload className="h-3 w-3 shrink-0" />
              <span>{readingFile ? "読込中..." : "JSON 読込"}</span>
            </button>
            <button
              type="button"
              data-testid="ctlut-reset-defaults-btn"
              disabled={disabled}
              onClick={() => {
                if (disabled) return;
                const res = colorTransferActions.clearQuarantineAndReset(projectId, scopeKey);
                if (res.ok) {
                  setLocalAlert(null);
                  setLocalNotice(res.message);
                } else {
                  setLocalAlert(res.message);
                }
              }}
              onKeyDown={handleButtonKeyDown(() => {
                if (disabled) return;
                const res = colorTransferActions.clearQuarantineAndReset(projectId, scopeKey);
                if (res.ok) {
                  setLocalAlert(null);
                  setLocalNotice(res.message);
                } else {
                  setLocalAlert(res.message);
                }
              })}
              title="既定設定へ戻す"
              aria-label="転写設定を初期化"
              className={`flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          </div>

          {bucket.customReferenceStats && (
            <div className="flex items-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-blue-fg)]">
              <ImageIcon className="h-2.5 w-2.5 shrink-0" />
              <span className="break-words">
                カスタム参照適用中（{bucket.customReferenceStats.sampleCount} 標本）
              </span>
            </div>
          )}

          {/* Confirmation Modal for JSON Pack Import */}
          {confirmAction && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="JSON 設定の読み込み確認"
              data-testid="ctlut-confirm-modal"
              className="flex flex-col gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-popover)] p-2 text-[10px] text-[var(--text-primary)]"
            >
              <span className="font-semibold break-words">
                設定「{confirmAction.label}」で現在のクリップ設定を上書きしますか？
              </span>
              <div className="flex items-center justify-end gap-1">
                <button
                  type="button"
                  data-testid="ctlut-confirm-cancel-btn"
                  disabled={disabled}
                  onClick={() => setConfirmAction(null)}
                  onKeyDown={handleButtonKeyDown(() => setConfirmAction(null))}
                  className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  data-testid="ctlut-confirm-apply-btn"
                  disabled={disabled}
                  onClick={handleConfirmImport}
                  onKeyDown={handleButtonKeyDown(handleConfirmImport)}
                  className={`rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  読み込む
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
